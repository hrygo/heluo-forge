# 文档总览

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DOC-001 |
| 文档名称 | 文档总览 |
| 版本 | V1.60.9 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | DSH 平台组 |
| 负责 | 平台组 |
| 审核 | DSH 平台组 |
| 批准 | DSH 平台组 |
| 最后更新 | 2026-12-19 |
| 门禁 | — |

## 1. 结论

本文档集服务于河洛企业级智能研发平台（Heluo Forge），工程标识统一为 `heluo-forge`；`CORP-DSH-*` 文档编号保持不变。

文档按读者和变更频率分类：范围与指标、跨域架构、实施计划、字段级契约、逐模块设计、运行与发布、跨团队协作、工程约定分别成目录，不再堆在单一子文档目录。

[需求与场景基线](<requirements/requirements-baseline.md>)是范围与指标的唯一真源；[总体架构](<architecture/platform-architecture.md>)保留跨域决策与摘要；字段级契约维护在 `contracts/`。内容按职责归属维护，具体冲突处理见 §6.2，不能仅凭 L1/L2/L3 层级或文档详细程度覆盖已有决策。

本总览负责文档导航、内容归属与治理规则。文档编号、版本、状态与责任信息只在正文维护；[文档清单](DOCUMENT-REGISTER.md)提供分类导航、只读查询入口及无正文的保留编号。

当前轻量市场索引契约、P0 取证单与 AIHUB issue #12 已建立，市场模式与当前状态见[索引契约 §1](<design/services/market-index.md#1-一页速览>)；代码存在或本地检查通过不代表 G0–G3 获批。DevOps/Gitee 按现有 CLI 只读基线评审，MCP 服务与核心补丁为条件项。

## 2. 文档地图

### 2.1 仓库入口职责

| 文件 | 负责 | 内容边界 |
|---|---|---|
| [根 README](../README.md) | 产品定位、成熟度与阅读入口 | 不维护开发命令、架构决策清单、契约字段或完整待确认台账 |
| [AGENTS.md](../AGENTS.md) | agent 的任务路由、授权边界、修改与验收要求 | 不复制贡献手册、文档元数据规范或本机个人配置 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | 贡献者环境准备、变更流程与评审提交 | 文档规则引用本总览；工程细则引用开发约定 |
| [SECURITY.md](../SECURITY.md) | 安全报告、敏感信息处理与支持范围 | 不虚构联系人，不承载业务系统的完整安全设计 |
| 本总览 / [文档清单](DOCUMENT-REGISTER.md) | 总览管导航与治理；清单提供查询入口和保留编号 | 分类、阅读路径或规则改变时才更新对应入口 |

### 2.1.1 宪法与治理分层总览

| 层级 | 核心载体 | 治理职责 |
|---|---|---|
| **L0 根入口与执行宪法** | [AGENTS.md](../AGENTS.md)、本总览、[CONTRIBUTING.md](../CONTRIBUTING.md)、[SECURITY.md](../SECURITY.md) | Agent 最高执行约束、文档治理与冲突裁决、人类协作门禁、安全底线 |
| **L1 平台演进与总体架构** | [平台化拓展指导纲领](architecture/platform-extensibility-charter.md)（持续演进顶层宪法）、[总体架构设计](architecture/platform-architecture.md)（ADR 总账）、[品牌与体验规范](architecture/product-brand-and-employee-experience.md)及专项架构文档 | 平台边界与 R1–R12 铁律、开箱即用红线唯一权威定义、总体架构与信任边界 |
| **L2 范围与需求真源** | [需求与场景基线](requirements/requirements-baseline.md) | 业务范围 S1–S10 / N1–N12、需求 REQ、指标 M1–M6 唯一真源 |
| **L3 工程与插件专项规范** | `docs/engineering/`（仓库结构、开发发布约定、DSH 插件高阶规范 P1–P12、SQLite 存储、发布配置） | 包边界、装配、准入、存储、发版与静态守卫细则 |
| **L4 可执行护栏与记忆** | `.agents/skills/`（11 个核心研发交付技能 + 1 个宣传视频技能）、`pnpm check`、敏感扫描验签、[`.pr_agent.toml`](../.pr_agent.toml)、[teamflow 记忆](teamflow/memory.md) | SOP 落地、Review 发 RC 拦截、机检闭环与长期工程备忘 |

### 2.2 领域文档职责

| 目录 | 内容 | 入口 | 主要读者 |
|---|---|---|---|
| `requirements/` | 范围、画像、场景、需求与指标 | [需求与场景基线](<requirements/requirements-baseline.md>) | 业务方、PM、安全、试点用户 |
| `architecture/` | 跨域决策、信任边界、领域设计、ADR | [总体架构设计](<architecture/platform-architecture.md>)；[平台化拓展与能力有序生长指导纲领](<architecture/platform-extensibility-charter.md>)；[产品品牌与员工体验规范](architecture/product-brand-and-employee-experience.md)；[专用访问评审](architecture/gateway-identity-review.md)，[静态 Key 接入](architecture/gateway-static-key-option.md)仅保留历史依据 | 架构评审、各团队负责人 |
| `plans/` | 关键路径、门禁证据、验收与试点运行 | [推广实施方案](<plans/rollout-plan.md>)；[平台化拓展执行实施方案](<plans/2026-12-18-platform-extensibility-execution-plan.md>)；市场侧 [P0 接入取证单](<plans/market-p0-verification.md>)；本地实施记录 [IAM 联合变更计划](<plans/2026-11-02-iam-gateway-atomic.md>)、[默认模型只读编排计划](<plans/2026-11-02-iam-default-model-readonly.md>)、[隔离消费实施计划](<plans/2026-11-02-iam-consumer-isolated.md>)、[收尾计划](<plans/2026-11-03-iam-mock-closeout.md>)；[多端凭据存储方案](<plans/2026-11-03-credential-multiplatform.md>)（默认组合止血、非生产样机与生产门禁分开）；执行侧 [IAM Issue 实施计划](<plans/2026-11-04-iam-issues-implementation.md>)、[双端验收矩阵](<plans/2026-11-04-iam-dual-platform-acceptance.md>)、[账号启动器计划](<plans/2026-11-04-iam-launcher.md>)；历史记账 [修复验收台账](<plans/fix-acceptance-ledger.md>)；[Issue #254 审查处置与覆盖台账](<plans/2026-11-12-issue-254-review-ledger.md>) | PM、实施团队 |
| `design/` | 逐模块详细设计的索引与状态 | [设计索引](<design/README.md>) | 插件与服务开发者 |
| `contracts/` | 外部系统字段级契约与限定范围的私有隔离契约 | [AI 网关契约](<contracts/gateway-contract.md>)；[IAM 消费隔离契约](<contracts/iam-consumer-isolated.md>)（source/mock见证/许可/合成工具与模型已分段验收；根联合已实现，本地验收已完成，真实准入未开放）；[IAM 只读订阅隔离契约](<contracts/iam-view-observer-isolated.md>)（私有source/mock接缝已验收；真实注册关闭） | 网关、模型与安全团队 |
| `operations/` | 分发、发布、回滚、支持和运行手册 | [运维索引](<operations/README.md>) | 平台运维、IT |
| `collaboration/` | 跨团队询问与回函协作 | [跨团队确认询问函](<collaboration/team-confirmation-letters.md>) | 发函人、各接入团队 |
| `engineering/` | 仓库结构、开发测试与发布约定、插件跨包规范 | [工程结构设计](<engineering/repository-structure-design.md>)；[SQLite 存储扩展与使用规范](<engineering/sqlite-storage-conventions.md>)；[常驻上下文 FinOps 规范](<engineering/resident-context-finops-conventions.md>) | 工程负责人、维护者 |
| `templates/` | 受控文档与模块设计模板 | [_template.md](<templates/_template.md>) | 全体撰写人 |
| `teamflow/` | 历史迭代波次的任务交付、审查与验收留档 | 按波次目录（`YYYYMMDD-rN-*`）归档，不替代终态受控文档 | 维护者、审计回溯 |
| `assets/` | 可离线打开的 HTML 图解与品牌资产 | [认证流程图解](<assets/enterprise-authentication-flow.html>)；品牌见[品牌全景](<assets/branding/cyber-long/index.html>)与[生图规范](<assets/branding/prompts.md>) | 评审与对接人员 |

完整目录从正文和保留编号派生，查询方式见[文档清单](<DOCUMENT-REGISTER.md>)。

## 3. 领域技术交付物

交付物的负责方、门禁与状态由各自正文维护；尚无正文的以[保留编号](DOCUMENT-REGISTER.md#13-无独立正文的保留编号)为准。负责团队按[模板](<templates/_template.md>)起草，只在决策变化时回写架构。下表只列启动前的问题，不维护交付进度。

| 交付主题 | 必须先回答 |
|---|---|
| IAM 接入 | `resource` 支持、claims、client 注册、TTL、撤销 |
| [AI 网关契约](contracts/gateway-contract.md) | 个人访问凭据协同、客户端 `baseUrl`、端点、SSE 与错误语义。各端点发送的字段见 [AI 网关请求头契约](contracts/gateway-request-headers.md) |
| 银河麒麟验证 | 内核、沙箱、原生模块、桌面壳 |
| DevOps CLI 接入 | 系统变更查询契约；澄清/进展受控写的范围、C3 分类及版本/回查待批待验；CLI 不足时另评替代形态 |
| Gitee CLI 接入 | CLI/双端产物、查询清单、JSON/凭据；常规研发/评审写范围、C3 分类、可信来源及回查待批待验 |
| 策略与审计 | 规则、`$DSH_HOME` 硬拒绝、客户数据外发确认（C3）、决策 schema、保留期 |
| 分发与市场 | registry、index、通道、回滚 |
| 终端打包 | Windows NSIS 安装包、macOS DMG、麒麟 deb 与 `systemd --user` 自启动 |
| 试点推广 | 分批计划、指标采集、支持渠道、退出条件，人数与范围见[需求基线](requirements/requirements-baseline.md#2-范围边界唯一真源) |

IAM 隔离开发见[机密认证设计](design/iam-confidential-isolated.md)、[客户端认证契约](contracts/iam-client-auth-isolated.md)和[消费隔离契约](contracts/iam-consumer-isolated.md)。终端凭据预置与计划续期的验证范围见[IAM 验证记录](design/verification/forge-iam.md)。历史离线验收见[机密客户端实施记录](plans/2026-11-02-iam-confidential-isolated.md)及[消费隔离实施记录](plans/2026-11-02-iam-consumer-isolated.md)。

企业研发跨模块草案：[全流程能力设计](design/plugins/forge-devops-lifecycle.md)、[工具动作契约](contracts/engineering-tools.md)、[CLI 工具链契约](contracts/engineering-cli-toolchain.md)、[观察事件契约](contracts/metrics-events.md)。覆盖已确认受控写目标与待审批项，不改变上述十项团队交付物的负责关系，也不代表接口已核验。

## 4. 协作与工程入口

| 入口 | 文档 | 用途与边界 |
|---|---|---|
| 跨团队回函 | [跨团队确认询问函](<collaboration/team-confirmation-letters.md>) | 原七域及专项子函路由；本轮网关新函、IAM 原函补充（含 2026-10-28 三项必要确认答复，见 IAM 专项函 §4.5.8）；回函核验后写契约，不自动准入 |
| 市场方案 | [轻量市场设计](<design/plugins/forge-market.md>)、[索引契约](<design/services/market-index.md>) | 评审稿；市场模式与当前状态见[索引契约 §1](<design/services/market-index.md#1-一页速览>)；不等企业批准或上线 |
| 公版与企业包 | [公版插件、企业私有包与官方 DSH 集成方案](<architecture/public-enterprise-bundle.md>)；[企业配置声明与读取机制](architecture/enterprise-config.md)；[企业配置端到端方案](architecture/enterprise-config-end-to-end.md)；[安装期网络区域判定与消费机制](architecture/network-zone.md) | 草案；企业接口和各目标平台待实测。网络区域的判定规则、中间文件示例与插件取用方式只见网络区域一文；企业配置的唯一声明、生成物与统一载体的结构只见企业配置一文，各环节是否已实现见其 §9；从管理员录入到终端读取的完整链路、逐键去向与命名空间划分只见端到端方案一文 |
| AIHUB 索引交付 | [issue #12](https://github.com/hrygo/heluo-forge/issues/12) | 外部交付 issue：URL、format-1、registry、更新/撤回时限、三目标联调；作为验收跟踪，不替代企业批准 |
| 市场来源与索引 | [企业 Artifactory + AIHUB 原生索引决策](<architecture/plugin-registry-source-decision.md>) | ADR-11/13 已确认唯一 npm 源与轻量索引，企业私版可经内部文件交付；市场模式与当前状态见[索引契约 §1](<design/services/market-index.md#1-一页速览>)；索引交付、三目标安装与全通道边界仍需验 |
| 市场调研 | [企业插件市场调研与落地建议](<architecture/plugin-market-research.md>) | 保留社区/官方证据；原Gitee制品和复杂审批控制面建议已由ADR-11替代 |
| Gitee 市场专题问询 | [私有化 Gitee 内部插件源码接入问询函](<collaboration/gitee-market-clarification.md>) | 仅内部定制源码group/repo/commit、权限与来源证据；npm同步/下载归企业仓库方，不代发或代表批准 |
| IAM 登录与权限专题问询 | [IAM 原函及本轮补充确认](<collaboration/iam-confirmation-letter.md#9-本轮补充确认正文代拟未发送>) | 补充正文先列业务需求、原函覆盖与待确认问题；原 21 项及已有答复保留；面向 IAM 团队补充产品依据，共同事项由实施团队协调汇总；未发送 |
| IAM 接入方案确认 | [DSH 研发助手接入企业 IAM 确认函](<collaboration/iam-access-confirmation.md>) | IAM 团队 2026-11-03 已逐项书面答复 C1—C11，2026-11-04 补充答复 D1—D3：按访问令牌撤销（仅 AT，刷新令牌不可撤销）、轮换窗口内仅旧值有效、刷新令牌滑动续期；默认退出不调用全局登出，DSH 侧联调未开始 |
| 专用访问评审 | [DSH 与 Agent 模型网关认证方案](architecture/gateway-identity-review.md) | 需求方已确认；路线 B 已选定，保留纯令牌路线的比较证据与决策背景；能力待联调，技术审核/批准待定 |
| 网关新问询 | [DSH 和应用 Agent 调用 AI 网关补充问询函](collaboration/gateway-confirmation-letter.md) | 先说明定制化 DeepSeek Harness 与应用自动调用两类场景，再按 CONF-GW-09—20 询问是否支持；正文面向网关团队；跨函问题对应与协调放在内部说明 §3.1，回函处置见 §3.2；已发出，2026-10-27 收到解答 v1.2，第二轮待发出 |
| 仓库结构 | [工程仓库结构与长期迭代设计](<engineering/repository-structure-design.md>) | 目录、模块边界、迁移与私有市场分层；已批准实施，业务能力仍按门禁验证 |
| 开发约定 | [工程开发与发布约定](<engineering/development-conventions.md>) | 分支、提交、测试分层、版本与发布边界 |
| 插件规范 | [DSH 插件高阶规范](<engineering/dsh-plugin-conventions.md>) | 插件装载形态、分轴与单写者、准入与失败模型、错误码契约、状态机、单一真源与面向用户的详情页规范 |
| 发布配置 | [CI 环境变量与私有配置规范](<engineering/env-and-private-config-conventions.md>) | 发布配置键的命名与声明、发布配置文档、出包与插件消费；草案，条款实现状态见其 §1.3，落地步骤见[实施计划](<plans/2026-12-09-env-and-private-config-standardization.md>)、[企业配置单一声明与统一载体实施方案](<plans/2026-12-10-enterprise-config-single-source.md>)、[发布配置单一 Secret 实施方案](<plans/2026-12-13-release-config-single-secret.md>)与[桌面扩展统一通道实施方案](<plans/2026-12-13-desktop-extensions-single-lane.md>) |
| 逐模块设计 | [设计索引](<design/README.md>) | 各扩展包与独立服务的详细设计状态与路径（含实现与验证入口） |
| Issue 交付调整方案 | [Issue 交付单元与研发职责调整方案](requirements/issue-delivery-adjustment-proposal.md) | 2026-11-03 用户已最终确认交付模型与四项取舍；基线为唯一范围真源，本文记录决定、落实顺序与 Agent 验证事项；SDD 已于 2026-11-03 全量退役 |
| 企业协作聊天方案 | [Agent 增强的企业聊天产品方案](requirements/enterprise-collaboration-chat-proposal.md) | 草案；单聊与群聊优先互通企业 IM，个人 Agent 提供私有总结；范围入基线与企业接口待确认 |
| 小原AI助手远程协作契约 | [小原AI助手与 DSH 远程协作方案及接口契约](contracts/yxim-dsh-channel.md) | DSH 插件与小原AI助手的绑定、交办和消息协议 |
| 云端专家智能体 PRD | [Forge 专家智能体产品需求文档](requirements/delegra-experts-prd.md) | 草案；在 DSH 中发现并 `@` 委派 Delegra 专家；范围、权限与接入待确认 |
| 云端专家智能体接入 | [Forge 专家智能体接入方案](plans/2026-11-18-forge-experts-integration-proposal.md) | 草案，暂缓实施。建议通过 DSH 插件与 Delegra 受限员工 API 接入，范围及企业契约待确认 |
| 员工个人记忆方案 | [员工智能助理个人记忆产品方案](requirements/employee-assistant-memory-proposal.md) | 草案；DSH 员工个人 bank、采集配置与管理员可见性；范围与接入待评审 |
| 跨模块冲突收口 | [跨模块冲突收口](<design/conflict-resolution.md>) | 五条跨模块冲突的定位与结论（责任方 2026-10-24 已确认）；确认不等于企业能力已联调 |
| 凭据模式 | [凭据存储模式](<design/credential-modes.md>) | SQLite 值级加密、旧存储保留与不可用时的 fail-closed 口径 |
| 客户端标识 | [DSH 客户端标识（UA）方案设计](<design/client-identification.md>) | Heluo 发行版本与 DSH 默认 UA，网关匹配和代理链路待联调 |
| 设置菜单与 Token 收敛 | [企业设置菜单统一与 Token 收敛详细设计](<design/enterprise-menu-and-token-unification.md>) | 双独立组合包、研发工具面板内置凭据与通用 IAM 边界；设计已生效，本地实现与外部验证分别见设计索引 |
| 设置与手动模型统筹计划 | [企业设置统一、Token 收敛与手动模型统筹实施方案](<plans/2026-11-13-enterprise-settings-and-manual-model-master-plan.md>) | CORP-DSH-PLAN-022 的历史波次与当前边界；手动模型计划为 PLAN-021，写入失败与回退事项见两份计划和 issue #305 |
| 运维入口 | [运维索引](<operations/README.md>) | 分发、发布、回滚、支持的待建交付物 |

辅助图解：[统一认证与模型访问](<assets/enterprise-authentication-flow.html>)、[工程结构提案](<assets/repository-structure-proposal.html>)、[网关静态 Key 方案（历史提议）](<assets/gateway-credential-options.html>)。三者可离线打开并保留页面源稿，不替代受控文档或当前实现清单；网关静态 Key 页描述的是 2026-10-20 原提议，先被 2026-10-22 ADR-14 取代；当前身份/用途目标见 ADR-16 与专用访问评审，历史图解不代表已选定路线，涉及旧 MCP 形态与工程整理时点的图文须结合现行需求和模块说明阅读。市场整体功能架构另见[插件市场功能架构图](<assets/plugin-market-architecture.html>)（V2.0.0 评审稿示意，不替代正文契约或实现清单）。开放 Issue 的排期分析另见[实施路径总览](<assets/issue-implementation-path.html>)（2026-10-23 辅助分析，人日为粗估，不构成排期承诺或门禁证据）。

## 5. 阅读顺序

使用账户页时，直接阅读 [IAM 用户指南](<../packages/forge-core-iam/docs/user-guide.md>)；开发或验证 IAM 时，阅读 [IAM 开发指南](<../packages/forge-core-iam/docs/developer-guide.md>)与[模块设计](<design/plugins/forge-iam.md>)。随包指南描述当前开发骨架，不是生产运行手册。

1. [需求与场景基线](<requirements/requirements-baseline.md>) §1–§6：先定范围、人群与指标。
2. [总体架构设计](<architecture/platform-architecture.md>) §1–§7：原则、总体架构、插件形态与五个领域。
3. [推广实施方案](<plans/rollout-plan.md>) §4–§8：关键路径、验收、风险与试点运行。
4. [AI 网关契约](<contracts/gateway-contract.md>) §4：当前人员、用途、路线 B 凭据、阶段能力判据、生命周期、预算与错误语义。
5. [设计索引](<design/README.md>) 与[开发约定](<engineering/development-conventions.md>)：进入实现前的模块边界与工程规则。
6. [跨团队确认询问函](<collaboration/team-confirmation-letters.md>) §4：按收件团队选择正文，填写联系人、期限与署名后转发。

## 6. 编写约定

本节承载全体撰写人共用的文档治理规则；agent 按任务读取，不在根指令中复制完整手册。

### 6.1 文档类型与元数据

需求、架构、计划、契约、协作、工程文档，以及后续详细设计和运行手册均按受控文档维护。使用[通用模板](templates/_template.md)；模块设计使用[模块模板](templates/design-template.md)，覆盖接口核验、权限、生命周期与测试。

| 类型 | 必备内容 |
|---|---|
| 文档信息 | 编号、名称、版本、状态、密级、编制、审核、批准、最后更新、门禁。交付责任明确时另填 `负责`，不从 `编制` 推断；只有不同于正文门禁时才另填 `交付门禁` |
| 编制依据 | 来源及适用版本、核验日期、已验方式与范围、未验项；上游源码路径不能当作本仓库文件 |
| 待确认表 | 具体问题、回答责任方、截止门禁；现有模块模板的“未决事项”表应同时写明截止门禁 |
| 版本历史 | 不写修订记录表：版本号只维护在文档信息，历史由 Git 提交记录承担 |
| 模块验证记录 | 记可追溯的版本、环境、结果与未验项；可放在模块设计的验证章节，或 `design/verification/` 的模块实测记录。后者不立文档编号或审批，不作为技术契约 |
| 仓库说明与模板 | 根 README、AGENTS、CONTRIBUTING、SECURITY、模块职责 README、仅描述当前代码行为的随包使用说明和模板不因存在而成为已批准的技术契约，不强加受控正文编号；随包说明不承载外部契约或生产准入批准 |

受控正文的文档信息表作为首个二级章节，使正文与派生清单使用同一份属性。

受控正文缺少必备内容时按草案处理，不标“评审稿”或“生效”。agent 代拟时标注“代拟”，未发生的审核、批准保持“待定”；既有真实记录保留，不倒填审批人。用户已确认的需求须记录确认人、日期、事项与适用范围，不得继续标为待第三方批准，也不得扩写为整篇技术方案获批。文档状态填写该版本的编审或归档阶段。已经完成并经确认的隔离契约或设计可在获批的范围内生效，适用范围和门禁明确其环境边界。单项决定或限定环境的批准可与草案、评审稿并存，确认事项与适用范围须明确其边界。多次确认时，表中填写所列决定对应的一个日期，其余历史决定保留在编制依据或原始记录中。

检查器按机器规则执行：受控正文的审核／批准只要不全是待定（允许“待定（…）”注解），文档状态就必须为“生效”。所有生效正文均须在文档信息表保留确认人、真实的 `YYYY-MM-DD` 确认日期、确认事项与适用范围，即使审核或批准栏仍标注待定，也不能只改状态。格式检查只证明记录形态完整，不等于确认事实已被核实。本文、文档清单、设计索引、运维索引的审核／批准栏沿用项目自身标识，不适用该确认记录规则，也不构成对外审批凭证。

本项目为单负责人开发：当前用户是需求与产品取舍的最终决策人，Agent 以第三方开发者角度建议、核验和实施。企业目标角色、提供方与文档中的团队责任表示使用场景或外部事实来源，不构成本项目的平台／安全／PMO 需求审批链。服务端权限、企业强制控制、接口能力与真实环境仍须核验；技术独立 AI 审查及用户针对实际版本的验收分别留证，不强制虚构其他人员 review 或批准。

### 6.2 内容归属与冲突处理

L1 是总体架构，L2 是需求与实施计划，L3 是字段级契约、模块设计及运行手册。层级描述内容粒度，不能单独决定冲突时的效力。

- 范围、场景和指标在需求基线维护；跨域决策与 ADR 在架构维护；排期、WBS、门禁证据和验收在计划维护。
- 外部字段、错误语义在对应契约维护；模块设计引用契约，只定义本模块接口和行为；运行手册记录经验证的操作与恢复步骤。
- 询问函承载问题和回函，不自动成为技术契约或准入批准；图解是辅助说明，不替代受控正文。
- 运行状态以当前实测为证，预期行为以有效契约及已确认决策为准。草案、未采纳备选、历史记录或实测偏差不自动修改预期行为；发现冲突时记录双方依据、适用版本和影响，交责任方裁定并同步受影响文档。
- 入口只保留导航和必要的跨域决策，不复制单模块状态、测试计数、完整范围、契约字段及单项进度。需要总表时读取正文或运行 `pnpm docs:catalog`，不提交派生表。

### 6.3 编号、命名与写法

- 新增受控文档前用 `pnpm docs:catalog` 核对可用编号。编号使用 `CORP-DSH-<域>-<三位序号>`，域为大写英文缩写；既有补充分号保留。编号不复用，已废止正文保留编号与路径，无正文的历史编号保留在[清单](DOCUMENT-REGISTER.md#13-无独立正文的保留编号)。
- 一份文件一个一级标题，使用 ATX 标题；中文为主，技术标识保留原文，缩写首次出现说明含义，术语对齐需求与架构的术语表。
- 结论先行，分开事实、决策、推断和待确认；推断显式标注。契约写可核对的字段与示例，验收写可判定断言，不用规划文本证明实测。
- 不写修订记录、变更日志或“本次更新”段落；版本、状态和日期只改事实所属正文。公共入口仅在分类导航、模块准入或共同决策变化时更新。
- 表格列数一致；代码块标注语言；仓库内链接使用相对路径与有效锚点。图示优先 Mermaid，离线资源放 `docs/assets/`，HTML 自包含且不引用外部脚本。
- 密级未指定时填“—”；示例使用占位值，不写真实地址、凭据、用户数据或本机绝对路径。外部规范注明适用版本与核验日期，不把当前网页内容套用到未验证的旧版本。

### 6.4 状态、版本与历史

| 项 | 规则 |
|---|---|
| 状态 | 正常推进为“待启动 → 草案 → 评审稿 → 生效”；已有交付证据且本文职责结束的实施计划、台账或历史制品说明标为“已归档”，保留正文与编号，并在门禁中注明交付证据和剩余边界。任一已建文档可按授权废止，保留原文和替代说明。回退写明原因 |
| 生效 | 受控正文须有真实审核与批准记录；未获得批准保持草案或评审稿。辅助索引由平台组维护，可直接生效，不代表正文方案获批 |
| 版本 | `V0.x` 用于草案与初步评审，`V1.0` 及以上用于正式评审稿与生效正文；辅助索引的版本不表示正文批准程度 |
| 升版 | 不兼容的契约或架构变更升主版本；新增章节或跨文档口径同步升次版本；文字修订及纯路径迁移升修订号 |
| 历史 | 由 Git 承担；正文不留修订记录表、变更日志或进展流水账，需要追溯时查提交历史 |

### 6.5 变更与验证

| 变更 | 必做动作 |
|---|---|
| 架构决策 | 更新或新增架构中的 ADR；版本维护在正文，字段仍留在契约 |
| 契约字段 | 先改对应契约；涉及跨域决策时同步 L1 摘要，变更保留待责任方确认状态 |
| 新增文档 | 使用对应模板，在正文分配编号；预留转正文时同一变更移除预留行；只补实际需要的导航入口 |
| 改名或移动 | 使用 `git mv`，同一变更更新全库引用；目录路径由文件位置读取，不再手工登记 |
| 版本变化 | 只改正文文档信息；不写修订行，不改历史编制依据所用版本 |
| 废止文档 | 保留路径与编号，标注废止原因及替代文档；无替代时明确写明 |

交付前运行 `pnpm check` 与 `git diff --check`。文档检查校验受控正文、设计和运维文档的元数据；其他目录在篇首 `## 文档信息` 表显式声明的编号也纳入目录。预留和废止记录参与全局编号校验，模板和不分配编号的模块验证记录不入目录。检查链接、锚点、表格与适用的审批规则；格式检查通过不等于内容正确或技术方案已经验证。

### 6.6 状态词与证据等级

同一事实只写一处：**实现与验证状态**写各模块记录，由[设计索引 §2.2](<design/README.md#22-实现与验证入口>)导航；**交付物负责方与门禁**写其正文，无正文的写保留记录；**排期、跨团队依赖与阶段门禁**写[推广实施方案](<plans/rollout-plan.md>)。单项进度、回函与复跑证据写对应 Issue、专项文档或原记录。门禁填写进入下一阶段所需的条件，可链接验收证据。模块设计的“模块状态”只写设计阶段（规划 / 可用 / 已废止）。

状态词按下表取值，不要互相替代：

| 词 | 含义 | 需要什么才能改口 |
|---|---|---|
| 未核验 | 接口、字段或命令未与提供方确认 | 提供方书面确认或实测记录 |
| 未测 | 尚无本仓库可复现的证据 | 一条可复跑的命令 + 证据位置 |
| 未联调 | 未对企业真实系统跑通 | 企业环境中的一次真实往返记录 |
| 待批 | 未获责任方或安全批准 | 签署记录（进入台账等可查载体） |
| 已实测 | 有可复现命令与证据位置 | 证据失效或环境变更时改回"未测" |
| 已联调 | 已在企业环境跑通并有记录 | 仅在企业环境再次跑通时维持 |

## 7. 治理依据与核验边界

核验日期：2026-10-20。已阅读以下官方资料，并核对本仓库入口、需求范围、工程配置、工作流和模块状态；资料与静态核对只支持文档组织及规则设计，不证明 agent 行为效果、远端保护、企业联调或双端部署已经验证。

| 来源 | 采用原则与本项目适用边界 |
|---|---|
| [OpenAI：Custom instructions with AGENTS.md](https://developers.openai.com/codex/guides/agents-md) | 项目指令分层、根规则与目录差异分开、审查规则简洁；不在仓库复制个人配置或扩大授权 |
| [GitHub：About the repository README file](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes) | README 说明项目用途、起步与参与入口，长文用链接组织；本项目保留受控文档目录，不迁到 Wiki |
| [GitHub：Setting guidelines for repository contributors](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/setting-guidelines-for-repository-contributors) | CONTRIBUTING 负责贡献流程和评审准备；仓库公开可见不代表授予开源许可 |

具体内容归属、文档层级与治理流程是结合本项目的维护选择；上述资料不构成团队审批，也不规定唯一的企业工程目录。
