# 专家智能体（`@heluo/forge-plugin-experts`）实现与验证记录

设计规格与验收判据见 [Forge 专家智能体管理插件详细设计](../plugins/forge-experts.md)（`CORP-DSH-DESIGN-023`）与 [Delegra 专家智能体员工访问与受限受理契约](../../contracts/delegra-expert-access.md)（`CORP-DSH-EXPERT-001`）。本页汇总当前已落地的离线单测、独立制品闭包、宿主预检与安装回读证据，并对目标终端和真实企业 Delegra 联调缺少证据的验收项标记为 `BLOCKED` / `NOT RUN`；在实机与企业联调闭环前，本页不替代生产准入（追踪见 [heluo-forge#243](https://github.com/hrygo/heluo-forge/issues/243)、[#244](https://github.com/hrygo/heluo-forge/issues/244)、[#1170](https://github.com/hrygo/heluo-forge/issues/1170)（原 [#245](https://github.com/hrygo/heluo-forge/issues/245)）、[#1171](https://github.com/hrygo/heluo-forge/issues/1171)（原 [#246](https://github.com/hrygo/heluo-forge/issues/246)）、[#247](https://github.com/hrygo/heluo-forge/issues/247)）。

## 固定代码基线

Forge 本地回归核验日期为 2026-12-10。Delegra 后端核验日期见对应验收项。

- **Heluo Forge（`hrygo/heluo-forge`）**：
  - 主干（`main`）已合入 `#423`（宿主预检探针）、`#424`（`CORP-DSH-EXPERT-001` 契约）、`#425`（`@heluo/forge-plugin-experts` Stage 3A）、`#426`/`#451`（`@heluo/forge-core-iam` RFC 8693 换票与加固）、`#446`（Stage C1）、`#450`（Stage C2 可信选择绑定、Forge Policy 外发门禁与 `#247` 请求关联持久化）、`#452`（独立安装验证）、`#453`（Stage C3 主助手受限工具桥接与 `#247` 合成信封）、`#479`（DSH 基线升级至 `0.2.2-rc.5`）及 `#484`（Stage C4 合集）。
  - **V1.1.0 交互收敛与安全加固增量（设计 PR `#876`）**：
    - **Phase 1（`#880`，commit `c33846d7`，CI 全绿）**：下线输入框 `@` 专家候选（Track B 无候选提交适配器 + P9 变异守卫）、`selectionToken` 强绑定 `payloadDigest`/`policyVersion`/`<= 60s` TTL 单次消耗、`POST /tasks/{taskId}/followups` 逐轮执行 `decideEgress` 与 HITL 校验、`LOCKED_REVOKED` 只读态与一键新建本地会话。
    - **Phase 2（`#883`，commit `284c4450` / `d11da6df`）**：企业授权专家目录（`sidebar.panellist` + `main` `forge-experts-directory`，支持延迟 `layout` 注入去重与旧宿主 `sidebar.footer.action` + `shell.overlay` 降级、打开聚焦及 `document` 级 Esc 焦点归还、多页 `cursor` 分页加载）、`DraftBridge`（Summon ≠ Submit：零自动发送、真实装配实时草稿防覆盖确认、显式复制降级、`UNBOUND` 暂存与 `LOCKED_BOUND` 跨专家自动开新会话）、`catalog.mjs` 可选 `domain`/最多 3 条 `samplePrompts` 透传、`GET /api/forge-experts/session-candidates`（保留 `/mentions` 完全等价别名）、`PUT /preferences` 同步返回 `viewVersion` 及 SSE 双发 `candidates-invalidated`/`mentions-invalidated`。
    - **Phase 3（`#886`，`feat/forge-experts-v1.1-phase3`）**：同步修订 `docs/requirements/delegra-experts-prd.md` 至 V0.11.0 代拟草案（`FE-FR-04/17`、`FE-AC-03/04/17` 与 §3.2 跨会话默认规则口径），补齐 `test/host-install.test.mjs` 独立制品目录视图装入/卸载清理与 `dispatchEnabled`/`managementEnabled` 顺序回退验证。
- **Delegra 后端（`hrygo/Delegra`）**：
  - `deploy` 已合入 `#91`（阶段 B 受限员工 API 骨架）及 `#92`–`#95`（K8s 智能调度落地）。
  - 阶段 B2 全部 4 个后端生产化 Issue 已在分支 `feat/employee-experts-runner-isolation`（`1a725a86fa`）完成实现、官方 Drizzle 快照（`0453_employee_expert_tasks.sql` + `0453_snapshot.json`）生成及安全加固，并已向 `hrygo/Delegra:deploy` 提交合集 PR 覆盖 [Delegra#99](https://github.com/hrygo/Delegra/issues/99)（RFC 8693 换票端点与 `verifyCredential`）、[Delegra#98](https://github.com/hrygo/Delegra/issues/98)（PG 单事务持久化与真实目录/`scope-check`/`authContinuityDigest` 适配器）、[Delegra#97](https://github.com/hrygo/Delegra/issues/97)（通用列表、`heartbeat-runs`、`live-runs`、单条 run 直访 404 与 WebSocket 私有 ACL 过滤）与 [Delegra#96](https://github.com/hrygo/Delegra/issues/96)（按任务 Runner 隔离、`runGeneration` 围栏、只读 `reuseRefs` 与运行时 `isIsolationVerified()` 503 探针）。

## 已落地离线与合成环境验证证据

| 验收面（对应设计 §6.2） | 复跑命令与覆盖范围 | 已验证结果 | 当前状态 |
| --- | --- | --- | --- |
| 历史真实 DSH 宿主基线（Stage C4 合集与跨包仿真） | `DSH_BIN="$(command -v dsh)" node --test packages/forge-plugin-experts/test/*.test.mjs tests/forge-experts-enterprise-e2e.test.mjs` | 2026-11-29 使用真实 DSH `0.2.2-rc.5` 实跑 `196 passed, 0 failed`，含 Web profile 装配探针、跨包 IAM 换票与 `forge-core-policy` 仿真、重启回读及 Stage C4 全量回归（V1.1.0 改动后的真实 `DSH_BIN` 复跑待目标终端补齐） | 历史实机基线 PASS（V1.1.0 待复跑） |
| V1.1.0 Phase 1–3 管理包全量离线单测、P1–P9 架构守卫与变异证明 | `node --test --test-timeout=20000 packages/forge-plugin-experts/test/*.test.mjs` | 2026-12-10 实跑 `218 passed, 0 failed, 1 skipped`（本轮无 `DSH_BIN`，目标 CLI 探针 `NOT RUN`）：覆盖 `@` 专家候选下线与 P9 变异守卫、`selectionToken` 载荷绑定/TTL/单次消费、`POST /followups` 逐轮 `decideEgress` 与 HITL、`LOCKED_REVOKED` 只读态、`DraftBridge`（Summon ≠ Submit、真实装配实时草稿防覆盖确认、`LOCKED_BOUND` 跨专家自动开新会话）、`sidebar.panellist`/`main` 延迟 `layout` 去重与 `shell.overlay` 降级（打开聚焦 + `document` 级 Esc 焦点归还）、目录多页 `cursor` 分页、`/session-candidates` === `/mentions`、`PUT /preferences` 同步返回 `viewVersion`、SSE 双发 `candidates-invalidated` 及既有 Stage C4 全量回归 | 离线单测 PASS（目标 CLI `NOT RUN`） |
| Delegra 员工契约连接器与 RFC 8693 换票 | `packages/forge-plugin-experts/test/delegra-client.test.mjs`、`packages/forge-core-iam/test/service-token-exchange.test.mjs` | 单次不透明凭据句柄零明文泄露、`scope` 信封复核、3xx 重定向拒绝、分页超限 fail-closed、幂等重放与 `409` 摘要冲突、传输失败、通用 5xx 和无法核验的成功回执按受理未知处理、明确拒绝保持原码、`by-request` 对账及 `apply()` 装配接线均已通过 | 离线单测 PASS |
| Delegra Stage B2 后端生产化与迁移快照校验 | `vitest run`（`check-migration-safety.test.ts`、`migration-snapshot-drift.test.ts`、`employee-token-exchange.test.ts`、`employee-experts-routes.test.ts`、`employee-experts-persistence.test.ts`、`employee-experts-acl-matrix.test.ts`、`employee-experts-isolation.test.ts`）+ `check-delegra-branch-policy.mjs` | 2026-11-25 实跑全部通过（DB 迁移安全 25/25 + 快照零漂移 1/1 + 服务端 19/19，`ok: 50 active patch(es)`），已提 PR 待 CI 全绿合入 `deploy` | 离线/合成 PASS（待合入） |
| 独立制品构建、离线安装、重启回读、目录视图装入/卸载、开关回退与未知格式保全（合成宿主） | `node --test --test-timeout=20000 packages/forge-plugin-experts/test/host-install.test.mjs` | 2026-12-10 实跑通过（独立制品合成宿主用例 PASS，目标 `DSH_BIN` 探针 `NOT RUN`）：构建独立 tarball 并离线安装、通过 `auditReleaseClosure` 审计；验证启用偏好经卸载重装与重启后完整回读、`schemaVersion: 99` 原字节零改动；在合成宿主中验证 `client.js` 主视图（`sidebar.panellist` + `main`）与旧宿主降级（`sidebar.footer.action` + `shell.overlay`）装入与 `ctx.effect` 完整卸载，以及 `dispatchEnabled=false`（`404 EXPERT_DISPATCH_DISABLED`）与 `managementEnabled=false`（`503 EXPERT_MANAGEMENT_DISABLED`）顺序回退与重开回读 | 合成宿主 PASS（目标 DSH `0.3.0-rc.2` 安装与目录视图由 #1171 实测覆盖；旧宿主降级与开关回退由合成宿主/单测覆盖） |
| 建包前宿主预检探针（离线闭包与 Client 槽位） | `FORGE_EXPERTS_TARGET=web node scripts/probe/run-forge-experts-host-preflight.mjs` | 2026-11-25 macOS arm64、DSH `0.2.2-rc.5`，独立合成夹具执行 `PASS=11`、`FAIL=0`。路由与连接使用夹具，存储域走宿主实现 | 合成宿主 PASS，目标端 UI 与企业联调待验 |

## 目标宿主接缝验证记录（#1170，原 #245）

2026-12-29 在目标内网环境完成 `@heluo/forge-plugin-experts` 目标宿主接缝实测：

- **版本与制品**：DSH `0.3.0-rc.2`、企业底座 `0.3.0`、Experts `0.3.0`；制品形态为页面导入 v3 与 CLI 单包；验证代码为分支 `feat/experts-delegra-integration` 当前工作树（本轮未单独记录提交 SHA 与制品 `sha256`）。
- **已验证步骤与结论**：
  1. **隔离安装与加载**：在隔离 DSH `0.3.0-rc.2` profile 安装企业底座 `0.3.0` 与 Experts `0.3.0`，插件加载成功。结果：`PASS`。
  2. **模拟登录与目录查询**：使用模拟登录建立员工会话，通过目录查询接口读取授权专家列表。结果：`PASS`。
  3. **DSH 原生 `@` 专家选择与提交**：在内网真实 DSH `0.3.0-rc.2` 输入框以原生 `@` 选择专家并发送任务，请求进入主助手轮次并调用委派工具（`forge_experts_delegate`），在 Delegra 创建任务。结果：`PASS`。
- **实际接缝路线**：DSH `0.3.0-rc.2` 不提供独立于 `inputTriggers` 的提交拦截 API（Track A 不存在），也不提供 `agentHooks.registerPreStep` 与 `inputTriggers` 的 `prepareSubmit` / `onDraftRecovery`。实际采用 **native adapter 事件路线**：`src/index.mjs` 在无 `agentHooks.registerPreStep` 且宿主提供事件与 agent/工具注册表时装配 `src/native-host.mjs` 的 `createNativeHostAdapter`；适配器消费 `agent/pre-step`、`session/event`、`agent/error`、`agent/disposed`、`session/disposed`，经 `tools.register` 注册受限专家工具，并在委派工具执行前以 `prestep.beforeToolCall` 守卫。宿主依赖缺失且无前置钩子时告警并 fail-closed 停用新派发；native adapter 工具注册或安装异常时回滚已注册路由与工具并终止装配。
- **合成宿主与单测覆盖**：`client.js` 的 `sidebar.panellist` + `main` 目录主视图、缺少 `layout.selectPanel` 时降级为 `sidebar.footer.action` + `shell.overlay`、`DraftBridge`（预选与提交分离、保护非空草稿、显式复制降级）由 `host-install.test.mjs`、`client.test.mjs` 等合成宿主与单测覆盖；`native-host.test.mjs` 覆盖原生 `@` 选择标记绑定、`agent/pre-step` 指令注入、工具执行前 `prepareTurn`/`beforeToolCall` 守卫、拒绝/取消/销毁结算，`prestep.test.mjs`、`tool.test.mjs` 覆盖前置守卫注册、缺失宿主依赖时停用新派发与注册回滚。结果：合成宿主与离线单测 `PASS`。

## 专家目录与目标绑定验证记录（#1171，原 #246）

2026-12-29 在目标内网 DSH `0.3.0-rc.2` 环境完成 `@heluo/forge-plugin-experts` 专家目录与目标绑定实机验收（项目负责人确认）：

- **已验证步骤与结论**：
  1. **专家目录安装与入口**：专家目录安装完成，「专家广场」与 `@` 候选展示正常。结果：`PASS`。
  2. **目录过滤与接单资格**：已终止与待审批 Agent 不再出现，非 Runner 专家不可接单；目录过滤修复 `9d3c445e5` 含在 `w11` 构建 `1fa71a5a4`。结果：`PASS`。
  3. **授权变更收敛**：授权变化后目录与委派权限及时收敛。结果：`PASS`。
  4. **目标绑定一致性**：所选专家与实际远端任务一致。结果：`PASS`。
  5. **输入与恢复边界**：同名专家区分、粘贴引用、重放、改稿、账号切换与草稿恢复均已验证。结果：`PASS`。
- **离线覆盖范围**：旧宿主 `shell.overlay` 降级与 `dispatchEnabled` / `managementEnabled` 开关顺序回退不在当前目标版本实测范围，由 `host-install.test.mjs`、`client.test.mjs` 等合成宿主与单测覆盖。

## 实机与企业联调阻断项（BLOCKED / NOT RUN）

以下验收项依赖目标终端、真实企业 IAM 或部署后实机联调环境，当前环境尚未完成验证：

| 验收项 | 依赖条件与跟踪项 | 当前状态 | 解除阻断判据 |
| --- | --- | --- | --- |
| 目标 DSH 发行物装入、原生设置页、两窗口并发与已开 `@` 菜单失效 | 目标终端可执行的 `DSH_BIN`（Web）或 `DSH_APP`（Desktop）；跟踪 [#1171](https://github.com/hrygo/heluo-forge/issues/1171)（原 [#246](https://github.com/hrygo/heluo-forge/issues/246)） | `PASS`（目录与目标绑定实机验收，2026-12-29） | 已在目标 DSH `0.3.0-rc.2` 内网实测专家目录安装、专家广场与 `@` 候选、目录过滤与授权收敛、目标绑定一致性及同名/粘贴引用/重放/改稿/账号切换/草稿恢复；旧宿主 `shell.overlay` 降级与开关顺序回退由 `host-install.test.mjs`、`client.test.mjs` 等合成宿主与单测覆盖 |
| DSH 原生聊天 `@` 点选、实际提交绑定、模型未调用兜底与草稿恢复 | 目标 DSH 原生输入/执行入口实机环境；跟踪 [#1170](https://github.com/hrygo/heluo-forge/issues/1170)（原 [#245](https://github.com/hrygo/heluo-forge/issues/245)） | `PASS`（目标宿主接缝，2026-12-29） | 已实测原生 `@` 选择与提交进入主助手轮次并经委派工具在 Delegra 创建任务；粘贴引用、重放、改稿、账号切换与草稿恢复已在 #1171 目标环境验证，普通文字、失效引用、停用与出站双顺序及拒绝后草稿与后续输入保留由 `native-host.test.mjs`、`client.test.mjs` 等合成/单测用例覆盖 |
| 企业 IAM RFC 8693 换票端点、四角色授权矩阵与撤权收敛实测 | Delegra Stage B2 合集 PR 合入部署 + 真实企业 IAM 测试组织；跟踪 [#244](https://github.com/hrygo/heluo-forge/issues/244) | `BLOCKED` | 冻结 `CORP-DSH-EXPERT-001 §9.3` 换票端点/`audience`/`resource`/声明集，装配真实专家外发策略并验证授权后只创建一次任务、卸载后拒绝，完成四角色矩阵及 `<= 5 min` 撤权收敛实测 |
| 真实 PostgreSQL 故障注入、通用运行列表私有 ACL 与跨会话 K8s Runner 隔离实机复核 | Delegra Stage B2 合集 PR 合入部署 + 目标 K8s 集群；跟踪 [#244](https://github.com/hrygo/heluo-forge/issues/244)、[#247](https://github.com/hrygo/heluo-forge/issues/247) | `BLOCKED` | 在真实 PG 与 K8s 集群复核事务回滚零任务、丢回执 `by-request` 对账、通用列表与 `heartbeat-runs`/`live-runs` 对同组织未获权同事零脱敏条目泄漏，以及双 DSH 会话调同一专家零上下文串扰 |

## 解除阻断与准入条件

目标宿主接缝（`#1170`）与专家目录/目标绑定（`#1171`）已完成实测；其余 `BLOCKED` 项仍需在已部署 Delegra Stage B2（`#96`–`#99`）的企业测试环境中补齐实测，并将实测日期、Git SHA、制品 `sha256`、命令输出与四角色矩阵结果回填本页后，方可按 [设计 §6](../plugins/forge-experts.md#6-逐文件实施与验收计划) 分阶段开启 `managementEnabled` 与 `dispatchEnabled` 并推进 [#243](https://github.com/hrygo/heluo-forge/issues/243)–[#247](https://github.com/hrygo/heluo-forge/issues/247) 关单。
