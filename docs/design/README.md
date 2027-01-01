# 逐模块设计索引

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DOC-002 |
| 文档名称 | 逐模块设计索引 |
| 版本 | V0.58.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | DSH 平台组 |
| 负责 | 平台组 |
| 审核 | DSH 平台组 |
| 批准 | DSH 平台组 |
| 最后更新 | 2026-12-31 |
| 门禁 | — |

## 1. 结论

本索引覆盖 DSH 产品扩展包、凭据支撑包、原生插件市场与独立服务。市场状态见[索引契约 §1](<services/market-index.md#1-一页速览>)。文档状态见各设计正文的文档信息，也可用 `pnpm docs:catalog` 查询。实现与验证证据见 §2.2。个人网关访问采用 Key 加 IAM 令牌并核验当前人员与 DSH 用途，应用访问受控开通，五分钟撤权与当前授权退出待核验。企业 IAM 配置、终端预置与计划续期见下文跨模块设计和模块验证记录。

详细设计使用[模块设计模板](../templates/design-template.md)，外部字段级契约仍以[契约目录](../contracts/gateway-contract.md)为唯一真源，设计只引用不复制。

## 2. 安装包设计

| 包 | 形态 | 设计文档 |
|---|---|---|
| `@heluo/forge-core-iam` | Host + Client 插件 | [plugins/forge-iam.md](plugins/forge-iam.md) |
| `@heluo/forge-core-credentials-keychain` | Host 凭据存储插件（SQLite 值级加密） | [credential-modes.md](credential-modes.md) · [多端凭据方案](../plans/2026-11-03-credential-multiplatform.md) |
| `@heluo/forge-core-policy` | Host 插件 | [plugins/forge-policy.md](plugins/forge-policy.md) |
| `@heluo/forge-plugin-skills-manager` | Host + Client 插件 | [plugins/forge-skills-manager.md](plugins/forge-skills-manager.md) |
| `@heluo/forge-enterprise-bundle` | umbrella bundle（通用底座：企业账号与模型） | [plugins/forge-enterprise.md](plugins/forge-enterprise.md) |
| `@heluo/forge-engineering-bundle` | umbrella bundle（企业研发工具套件） | [plugins/forge-engineering.md](plugins/forge-engineering.md) |
| `@heluo/forge-plugin-xiaoyuan` | Host + Client 插件（小原AI助手通道） | [plugins/forge-xiaoyuan.md](plugins/forge-xiaoyuan.md) |
| `@heluo/forge-plugin-wps` | Host + Client 插件（云文档接入：列目录、搜索、详情、下载、上传） | [plugins/forge-docs.md](plugins/forge-docs.md) |
| `@heluo/forge-plugin-meeting` | Host + Client 插件（小原会议：发起、加入、观看与在应用内共享屏幕） | [plugins/forge-meeting.md](plugins/forge-meeting.md) |
| `@heluo/forge-gateway` | 配置 bundle | [plugins/forge-gateway.md](plugins/forge-gateway.md) |
| `@heluo/forge-hindsight` | Host + Client 插件 | [plugins/forge-hindsight.md](plugins/forge-hindsight.md) |
| `@heluo/forge-core-brand` | 配置 bundle | [plugins/forge-brand.md](plugins/forge-brand.md) |
| `@heluo/forge-plugin-devops` | CLI 接入（工具面 + 设置页 + 新会话变更选择器） | [plugins/forge-devops.md](plugins/forge-devops.md) |
| `@heluo/forge-plugin-devops-workbench` | Host + Client 插件 | [plugins/forge-devops-workbench.md](plugins/forge-devops-workbench.md) · [需求澄清与文档交付详设](plugins/forge-devops-workbench-req-clarify.md) · [多人并行开发规约](plugins/forge-devops-workbench-dev-guide.md) |
| `@heluo/forge-plugin-gitee` | CLI 接入（工具面 + 设置页） | [plugins/forge-gitee.md](plugins/forge-gitee.md) |
| `@heluo/forge-plugin-experts` | Host + Client 插件 | [专家智能体管理插件详细设计](plugins/forge-experts.md) |
| `@heluo/forge-plugin-egm` | Host 插件（EGM 技能集随包交付） | [plugins/forge-egm.md](plugins/forge-egm.md) |
| `@heluo/forge-plugin-ppt-report` | Host 插件（PPT 汇报技能随包交付） | [plugins/forge-ppt-report.md](plugins/forge-ppt-report.md) |
| `@heluo/forge-plugin-desktop-actions` | Client 插件（系统文件管理器右键菜单动作） | [plugins/forge-plugin-desktop-actions.md](plugins/forge-plugin-desktop-actions.md) |
| `@heluo/forge-plugin-ontology` | Host + Client 插件（项目本体与团队经验层，随包 Skill） | [plugins/forge-ontology.md](plugins/forge-ontology.md) |
| `@heluo/forge-plugin-mail` | Host + Client 插件（企业邮件原生集成：`origin/alpha` `.dsh-version = 0.4.0-rc.2` 下已完成 Stage 1–4、Wave 1–8、`F1`–`F30` 与 `Q6` `dsh-resource://mail/*` 跨插件只读客户端资源协议，SQLite `v13` / 33 张 `STRICT` 表 + 26 条索引、`stream-download` 退役 `kind: 'binary'`、`040D-Q2` 默认不限总缓存配额、`040G-Q2/Q7` 预设守卫、`小原邮件WS` 页内嵌入式伴读栏、macOS `officeKit` `5/5` 与隔离 `0.4.0-rc.2` 活宿主验证通过，在 `alpha`（`0.4.0-rc.2`）分支 `deploy/build.json` 中默认启用随员工包交付（正式 `vX.Y.Z` 发版仍受企业实机验收门禁约束）；实测边界与企业实机待验项见 §2.2） | [xiaoyuan-mail-native-integration.md](xiaoyuan-mail-native-integration.md) |
| `@heluo/forge-ui` | 构建期静态 UI SDK（`devDependency`，零运行时依赖，可用） | [plugin-ui-framework.md](plugin-ui-framework.md) |
| `@heluo/forge-sdd` | 已退役（包与 CLI 已删除；非 Host） | [plugins/forge-sdd.md](plugins/forge-sdd.md) |
| 原生插件市场 | DSH 内置 + AIHUB 索引 | [plugins/forge-market.md](plugins/forge-market.md) |

本表登记模块与装载形态，不重复正文的生命周期和待确认项。模块准入读对应设计；实现与验证读 §2.2 的模块记录。设计文档落盘不表示模块已实现。

### 2.1 跨模块设计

[桌面数据采集与存储](client-data-collection.md)（CORP-DSH-DESIGN-035）定义企业底座与桌面壳的事件边界、身份、离线队列和双网 ES 写入。

[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)（CORP-DSH-DESIGN-030）贯通桌面应用入口、企业身份与模型启用、异常续接和首项任务验收。

[小原 Work 产品 UI 设计规范](ui-design-guidelines.md)（CORP-DSH-DESIGN-036 V2.0.0）确立「小原 Work」产品命名唯一真源（豁免根 README）、DSH 宿主零修改与六类 UI 载体边界、双模式品牌色与 `--dsw-*` / `--fui-*` Design Tokens 映射、排版度量（`font-weight <= 500`）、设置侧栏排序矩阵、渐进式披露与无障碍规范，以及全仓前端插件门禁标准（存量整改跟踪 [issue #884](https://github.com/hrygo/heluo-forge/issues/884)）。

[小原 Work 插件统一 UI 框架与公共组件规范](plugin-ui-framework.md)（CORP-DSH-DESIGN-043，V1.1.0；生效）定义 `@heluo/forge-ui` 构建期静态 SDK 三层零耦合架构与 4 项核心 ADR、`--fui-*` 双主题 WCAG 2.1 AA 衍生层（`FUI_SEMANTIC_TOKENS` 1:1 校验）、六类原生 UI 载体（S1–S6）、18 类 DSH 原语与 18 个高阶模式组件契约（100% `.fui-*` 样式闭合）、`P13` 跨新会话子页面定位与 `R7` 草稿桥及 5 层 `Esc` 退栈运行时、宿主安全 `./jsx-runtime`、静态 UI 注册表 `scripts/lib/ui-registry.mjs` 及 8 项自动化 CI 聚合守卫（`runForgeUiDesignGuards`）；配套实施路线见 [统一 UI 框架实施方案](../plans/2026-12-29-plugin-ui-framework-implementation-plan.md)（CORP-DSH-PLAN-054，V1.1.0）。

[IAM 机密客户端认证设计](iam-confidential-isolated.md)覆盖 Host 受信来源、终端密钥预置和授权隔离；[机密认证契约](../contracts/iam-client-auth-isolated.md)定义配置与接口，[官方宿主集成方案](../architecture/public-enterprise-bundle.md#6-iam个人-key-与升级)定义私版配置边界。目标企业部署使用机密认证，实际登记、计划续期与目标终端安装仍须分别验收。

网关凭据设计横跨身份插件与网关配置，不属于单个包，单独成文：[网关凭据双模式支持设计](credential-modes.md)（CORP-DSH-DESIGN-001；采用路线 B 双因子协同，与应用凭据构成两类运行态，非运行时二选一回落；适配层 V1 由 `forge-iam` 受控模型运行时承载，`forge-gateway` 保留配置与抽离目标；上游规范未冻结）。

策略判定横跨策略引擎、内容规则与组织策略分发，单独成文：[策略判定模型设计](policy-model.md)（CORP-DSH-DESIGN-020；动作分类 + 内容规则 + 流程规则 + 身份与证据五轴，目录只登记六条写动作、读动作出闸，内容/流程/路径/确认各由独立开关控制且默认全关，`gitee.git.push` 与 DOP 状态流转在开关开启后经问答卡片确认，`gitee.review.record` 不由 Agent 发起；内容规则 ≤30 条正则、不做语义分析；流程事实源不可用时跳过并记 `unevaluated`）。组织策略以包内 `policy/` 数据目录的签名信封随包下发（[策略与审计详细设计 §5.1.4](plugins/forge-policy.md#514-组织策略数据目录2026-11-16)）：ed25519 验签、不设有效期、随补丁版本更新，不单独成数据包（签发权与发版权同在平台组，拆包的生命周期成本高于收益）。需求基线口径已按本文同步修订（V3.3.0，2026-11-20）：写动作按分类默认开放，拦截由八条独立开关逐条开启；范围票据已取消，确认走宿主问答卡片。
[DSH 客户端标识（UA）方案设计](client-identification.md)（CORP-DSH-DESIGN-015）定义 Heluo 发行版本头与宿主默认 UA 的装配，字段清单见 [AI 网关请求头契约](../contracts/gateway-request-headers.md)。

企业底座独立交付账号和模型功能。桌面应用可按需启用研发套件，依赖同一 profile 的匹配底座；DevOps 与 Gitee 的凭据设置位于各自面板。见[企业设置菜单统一与 Token 收敛详细设计](enterprise-menu-and-token-unification.md)。

市场的社区/官方源码调研与选型依据见[企业插件市场调研与落地建议](<../architecture/plugin-market-research.md>)；Gitee 侧能力澄清见[专题问询函](<../collaboration/gitee-market-clarification.md>)。原研究为历史证据，来源方向由 [ADR-11](<../architecture/plugin-registry-source-decision.md>)，轻量索引模式由 ADR-13 替代；契约与真实接入仍需分别验证；市场模式与当前状态见[索引契约 §1](<services/market-index.md#1-一页速览>)。

[企业研发全流程能力面](plugins/forge-devops-lifecycle.md)（DESIGN-013）统一六阶段地图、形态判定、人机双面、工程追溯、观察指标及开放决策。工具字段与事件字段分别见[工程工具契约](../contracts/engineering-tools.md)、[观察事件契约](../contracts/metrics-events.md)；不新增安装包，不代表内网接口或受控写已准入。

专用访问的完整决策比较及验收细化见[评审稿](../architecture/gateway-identity-review.md)，提供方问题见[网关新函](../collaboration/gateway-confirmation-letter.md)与[IAM 原函覆盖评估](../collaboration/iam-confirmation-letter.md#8-本轮需求覆盖评估与补充确认清单平台内部)。

[企业产物发布与分享设计](enterprise-artifact-publishing.md)（CORP-DSH-DESIGN-021）定义通用 HTML 发布、企业 IM 分享、DSH 收件及实施取证。 [金鱼审查证据](../engineering/reviews/enterprise-artifact-publishing-egm.md)

[CI 合并与发版链路分阶段耗时优化设计](ci-pipeline-staged-optimization.md)（CORP-DSH-DESIGN-038；草案）记录 `check.yml`、`scripts/ci-classify-changes.mjs`、`dsh-rehearsal-nightly.yml` 与 `release-bundle.yml` 的 as-built 状态、门禁与缓存缺口及 Phase 0–5 收敛架构，覆盖 PR base 变更重验、DSH L1/L2 fail-closed 路由、夜间冷装单一所有者、文档快路径守卫、Node 原生分片和发版缓存完整性，整改与验收跟踪 [issue #1204](https://github.com/hrygo/heluo-forge/issues/1204)。

[常驻上下文 FinOps 门禁设计](resident-context-finops-gate.md)（CORP-DSH-DESIGN-042，V1.4.0；评审稿，阶段 1–4 工程门禁与 9 包纯抽离已落地）覆盖全部 9 个注册聊天工具的包、仓库静态与构建期 Post-Fetch `SKILL.md` frontmatter，定义 `./resident-context` 纯导出契约、码点级离线加权 token 估算（`weighted-v1`）、KV-Cache 前缀稳定性检查、按 `deploy/build.json` 真实拓扑划分的制品级双桶绝对上限、`.agents/skills/review-forge-pr` 6 项防盲删审计条例（5 项 P1 阻塞 + 1 项 P2 建议）、G1–G6 与 17 条正负向测试矩阵验收标准及窗口期（`2026-12-26T00:00:00+08:00` 至 `2027-01-10T23:59:59+08:00`）后零豁免绝对冻结门禁，整改跟踪 [issue #1323](https://github.com/hrygo/heluo-forge/issues/1323)。

[小原邮件（Zy-Mail）DSH 原生集成与四阶段重构规划方案](xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040，V3.7.0；评审稿）及其十一份独立子文档构成 `@heluo/forge-plugin-mail` 的 M0 + 四阶段完整演进蓝图（当前 `origin/alpha` 基线 `.dsh-version = 0.4.0-rc.2` 已完成 Stage 1–4、Wave 1–8、`F1`–`F30` 与 `Q6` `dsh-resource://mail/*` 跨插件只读客户端资源协议，含 SQLite `v13` / 33 张 `STRICT` 表 + 26 条索引、7 个只读原生工具与冷热分层 `xiaoyuan-mail` Skill（常驻上下文 779 / 1000 tokens）、`stream-download` 退役 `kind: 'binary'`、`040D-Q2` 本机附件总缓存默认不限配额（单文件 `2 GB` 上限）、`040G-Q2/Q7` 企业预设守卫、`040J-Q2` 共用既有受管模型配额、Office/CSV/Markdown 只读预览与 `officeKit` 高保真预览、ZIP 打包、人工二步确认发后撤回、默认工作区「小原邮件WS」与页内原生嵌入式伴读栏及 Stitch 30 屏对齐；细分测试边界与 macOS `officeKit` `5/5`、隔离 `0.4.0-rc.2` 活宿主及锁定基线 M0-B/FTS5/ASAR 探针实测结果见[小原邮件实现与验证记录](verification/forge-plugin-mail.md)；真实企业 IAM/Coremail XT5 M2 联调、Windows/银河麒麟 `officeKit` 探针、桌面端安装包重建与真实桌面宿主双主题目视验收仍待完成）：Stage 1（评审稿，最小安全收发闭环与 TSX+`esbuild` 前端工程形态，随员工包按配置禁用交付）含[模块 1 宿主壳层与 Tokens](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)（CORP-DSH-DESIGN-040A）、[模块 2 高密度列表与阅读区](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md)（CORP-DSH-DESIGN-040B）、[模块 3 专注写信与发送安全](xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md)（CORP-DSH-DESIGN-040C）、[模块 6 安全、同步与传输](xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md)（CORP-DSH-DESIGN-040F）、[模块 8 Stage 1 实施合同](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)（CORP-DSH-DESIGN-040H）与[模块 11 桌面壳融合登录、原生连接体验与会话保活](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)（CORP-DSH-DESIGN-040K）；Stage 2（评审稿，确定性多批晨报、读信研判卡与 `0.4.0-rc.2` 隔离 `ctx.schedule` 活验已就绪）含[模块 10 原生每日晨报与研判工作台](xiaoyuan-mail-native-integration/10-native-daily-briefing.md)（CORP-DSH-DESIGN-040J）；Stage 3（评审稿）含[模块 4 今日工作台与知识／附件／规则](xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md)（CORP-DSH-DESIGN-040D）与[模块 5 企业生态联动与域名提示](xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)（CORP-DSH-DESIGN-040E）；Stage 4（评审稿，收敛为 7 个只读原生工具 + UI 独占写回）含[模块 7 原生工具与随包 Skill](xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)（CORP-DSH-DESIGN-040G）；贯通全阶段的[模块 9 统一 SQLite 数据架构与演进规划](xiaoyuan-mail-native-integration/09-sqlite-data-model.md)（CORP-DSH-DESIGN-040I，草案）基于 Stage 1 基表按阶段纯增量演进；附离线[交互原型](../assets/coremail-native-migration-demo.html)（全阶段体验走查原型）。原双态外挂与 iframe 融合方案[Coremail「一壳两用」与双形态端到端闭环架构总方案](coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032 及其 9 份子文档）实现已于 PR `#1201` 撤销，方案文档已标注废止归档，由 `CORP-DSH-DESIGN-040` 替代。

[小原邮件 DSH 插件全栈体验优化设计与差距分析](xiaoyuan-mail-dsh-ux-optimization.md)（CORP-DSH-DESIGN-046，V1.3.0；评审稿）对照独立原生端 `Opt-01`–`Opt-19` 与本机运行态只读观测，定义 DSH 宿主四大法定表面（对话轻量层、独立主工作区、对话流 S5 原生卡片与宿主设置/引导层）收敛边界、57 项 `LIVE_DSW_TOKENS` 与新增 `--fmail-*` 公共语义扩展 Token、Wave 7–8 原生槽位融合契约（`@` 引用芯片、`/mail` 选择器、`input.dock`、`header.utilities`、`assistant-actions`、`contextMenus`、`shortcuts` 与定时晨报计划）、`小原邮件WS` 页内嵌入式伴读栏、异常降级规格及 Stitch `2902248921727723040`（35 节点：`01`–`03`、`F1`–`F30`）目标设计基线，跟踪 [issue #1311](https://github.com/hrygo/heluo-forge/issues/1311)。

[小原 Work DSH 0.4 运行时上下文管理、辅助模型接管与状态升级治理设计](dsh-04-runtime-governance.md)（CORP-DSH-DESIGN-047，V1.0.0；评审稿）统一定义企业底座、IAM 与桌面壳在 DSH `0.4.0-rc.2` 基线下的三项跨域治理契约与 6 幅离线 SVG 架构图解：`compaction-basic` 摘要 `12000` 封顶与单轮输出 `maxTokens` 双轨解耦及 `327,680` 三段式水位门禁（含 `2000px` / `768 KiB` 多模态图片体积治理与升级脏配置清洗）、辅助模型公网候选清空与两阶段企业路由（阶段一动态跟随用户所选默认模型、阶段二按 `plugin.iam.auxiliaryModel` 隐藏注入且按 4 类辅助 `purpose` 准入，`auto-review` 锁定会话 `'primary'`），以及导入前 `ensureUpgradeState` 纯 `v2` 状态快照保护与 `--restore-dsh-state` 三步原子离线回滚，跟踪 [issue #1385](https://github.com/hrygo/heluo-forge/issues/1385)。

Delegra 侧的专家执行面横跨运行时镜像与 Kubernetes 沙箱，同属跨模块设计：[运行时镜像设计](delegra-runtime-images.md)（CORP-DSH-DESIGN-022）定义 17 个 `linux/arm64` 制品与按摘要选用；[Kubernetes 智能调度设计](delegra-k8s-scheduling.md)（CORP-DSH-DESIGN-024，V2.0.0）及其五份独立落地详设（[模块 1 路由与 ARM64](delegra-k8s-scheduling/01-profile-routing-arm64.md) CORP-DSH-DESIGN-024A、[模块 2 单向预热池](delegra-k8s-scheduling/02-warm-pool-sandbox-claim.md) CORP-DSH-DESIGN-024B、[模块 3 集群级零信任代理](delegra-k8s-scheduling/03-cluster-gateway-proxy-authz.md) CORP-DSH-DESIGN-024C、[模块 4 Cilium 与 Kata-FC](delegra-k8s-scheduling/04-cilium-isolation-kata-fc.md) CORP-DSH-DESIGN-024D、[模块 5 SSA 与弹性反压](delegra-k8s-scheduling/05-ssa-quota-backpressure.md) CORP-DSH-DESIGN-024E）定义按专家画像路由、`agent-sandbox v1beta1` 单向预热池、集群级零信任代理与逐请求撤权、Cilium/Kata-FC 硬隔离及 SSA 配额反压，三阶段分别由 `hrygo/Delegra` 的 #72、#73 与 #74、#75 与 #76 承接，本仓库按 [issue #420](https://github.com/hrygo/heluo-forge/issues/420) 跟踪并以 #394、#395、#397 验收；[专家智能体运行时策略、Guardrails 与 HITL 门禁设计](expert-runtime-policy-hitl.md)（CORP-DSH-DESIGN-029）定义独立于 Skill 与静态工具清单的运行时三态裁决契约、终端与云端单调收紧协同边界、高风险动作 HITL 强绑定确认流及安全测试矩阵，按 [issue #540](https://github.com/hrygo/heluo-forge/issues/540) 跟踪。

### 2.2 实现与验证入口

按模块查阅当前实现与验证边界。模块记录区分本地离线用例、本机探针、历史实机和未验环境；任何一类证据都不能直接代替其他层级或生产准入。

| 模块 | 实现与验证记录 |
|---|---|
| `forge-iam` | [IAM 实现与验证记录](verification/forge-iam.md) |
| `forge-skills-manager` | [技能管理器实现与验证记录](verification/forge-skills-manager.md) |
| `forge-credentials-keychain` | [凭据存储实测边界](verification/forge-credentials-keychain.md) |
| `forge-policy` | [策略与审计实测边界](verification/forge-policy.md) |
| `forge-experts` | [专家智能体实现与验证记录](verification/forge-experts.md) |
| `forge-egm` | [EGM 随包技能插件](plugins/forge-egm.md#实现与验证记录) |
| `forge-ppt-report` | [PPT 汇报随包技能插件](plugins/forge-ppt-report.md#实现与验证记录) |
| `forge-plugin-desktop-actions` | [系统右键菜单实现与验证记录](verification/forge-plugin-desktop-actions.md) |
| `forge-plugin-mail` | [小原邮件实现与验证记录](verification/forge-plugin-mail.md) |
| `forge-enterprise` | [企业账号与模型组合](plugins/forge-enterprise.md#实现与验证记录) |
| `forge-brand` | [品牌与外观实现与验证记录](plugins/forge-brand.md#实现与验证记录) |
| `forge-engineering` | [研发工具组合](plugins/forge-engineering.md#实现与验证记录) |
| `forge-xiaoyuan` | [小原AI助手通道](plugins/forge-xiaoyuan.md#实现与验证记录) |
| `forge-wps` | [云文档接入实现与验证记录](plugins/forge-docs.md#实现与验证记录) |
| `forge-meeting` | [小原会议实现与验证记录](verification/forge-meeting.md) |
| `forge-devops` | [DevOps 接入](plugins/forge-devops.md#实现与验证记录) |
| `forge-devops-workbench` | [DOP 工作台实现与验证记录](plugins/forge-devops-workbench.md#实现与验证记录) |
| `forge-gitee` | [Gitee 接入](plugins/forge-gitee.md#实现与验证记录) |
| `forge-market`（历史参考包） | [历史实现及证据边界](plugins/forge-market.md#11-历史参考实现不属目标) |
| `market-index` | [只读索引校验器](services/market-index.md#实现与验证记录) |
| `forge-sdd`（已退役） | [历史验证与开放项](plugins/forge-sdd.md#8-验证与开放项) |
| DSH 客户端标识 | [UA 实现落点与验证](client-identification.md#9-实现落点与验证) |

### 2.2.1 IAM 离线验收清单

见 [IAM 离线验收清单](verification/forge-iam.md#iam-离线验收清单)。

#### 按策略关闭项与剩余可模拟项

见 [IAM 决定与剩余边界](verification/forge-iam.md#按策略关闭项与剩余可模拟项)。

五条跨模块冲突（policy fail-open、无 policy 降只读、审计失败是否阻断、SDD 本地／CI 双路径、历史市场行与 SDD 挂载口径）的定位与结论见[跨模块冲突收口](conflict-resolution.md)（DESIGN-014）；**五条已由责任方 2026-10-24 逐条确认**——确认的是组织做法，不等于企业能力已联调（C4 的 CI 侧、C5 的安装与依赖事实仍待证据），也不放开任何受控写。

## 3. 独立服务设计

| 服务 | 代码位置 | 设计文档 | 状态 | 主要待确认 |
|---|---|---|---|---|
| DevOps MCP 服务 | `services/devops-mcp/` | [services/devops-mcp.md](services/devops-mcp.md) | 条件建设，当前不建设 | CLI 前提不成立时先评审形态变更、范围与成本，批准后才启动 |
| 索引契约与校验 | `services/market-index/` | [services/market-index.md](services/market-index.md) | 评审稿；只读校验器可用 | AIHUB 索引 URL/JSON/更新 SLA、Artifactory 终端认证与三目标安装待验 |
| AIHUB 上架门禁 CLI | `services/market-index/` | [services/aihub-gate.md](services/aihub-gate.md) · [外部契约](../contracts/aihub-gate.md) | 评审稿；仓内实现与脱仓离线验收已完成（`CORP-DSH-DESIGN-044` / `CORP-DSH-CONTRACT-022`） | AIHUB 企业制品库双仓推送拉取、真实生产索引与流水线联调待验 |
| 河洛 Forge 企业版桌面壳 | `services/forge-desktop/` | [services/desktop-shell.md](services/desktop-shell.md)（含 6 份专题子文档：[模块与接口](services/desktop-shell/01-architecture-and-modules.md)、[壳内认证与数据](services/desktop-shell/02-iam-security-and-data.md)、[流程与失败模式](services/desktop-shell/03-lifecycle-and-failure-modes.md)、[可观测性](services/desktop-shell/04-observability.md)、[打包与升级](services/desktop-shell/05-packaging-and-updater.md)、[测试矩阵与未决事项](services/desktop-shell/06-testing-and-open-issues.md)） | 草案；模块、用例与清单已具备（状态：可用），Electron 运行与打包链未验证 | 锁定版 launch URL 形态、Electron 内嵌 Node 下的凭据存储、独占 profile `heluo-desktop` 与固定端口的真机冒烟、三平台打包链以计划 CORP-DSH-PLAN-026 的 P0 探针为准 |
| IAM 命令行启动器 | `services/forge-cli-launcher/` | [分发与会话选择方案](../plans/2026-12-04-iam-cli-distribution.md) | 实现与验证状态见 [IAM 验证记录](verification/forge-iam.md) | 按目标终端验收安装、PATH、升级与卸载 |

[ADR-11/13](<../architecture/plugin-registry-source-decision.md>)已确认企业 npm 为唯一 npm 源与 AIHUB 原生索引；企业私版也可经内部文件交付；007/012 为评审稿，不以文档定版代表准入。本项目不建生成器、服务、写前授权或全通道强制；市场模式与当前状态见[索引契约 §1](<services/market-index.md#1-一页速览>)。部署与运维边界见[部署说明](../../deploy/README.md)。

## 4. 设计顺序

依赖方向决定顺序：身份与策略先定，组合包最后收敛。

```text
forge-iam → forge-policy → forge-enterprise
forge-policy + forge-devops + forge-gitee → forge-engineering
forge-gateway → forge-brand → forge-market
forge-devops → CLI 前提核验 → 形态评审获准后才建设 devops-mcp
forge-gitee → 历史 SDD 兼容（已删除）
AIHUB 索引 JSON → DSH 原生市场的目录来源
```

- 身份与策略改变工具管线行为，先设计，避免其他包按错误假设返工。
- 组合包依赖各成员包的入口与禁用语义，最后设计。
- 市场不再自建目录服务或接入包；索引契约与 AIHUB 交付单独验收。

## 5. 完成判据

一份模块设计可进入实现，需要同时满足：

1. 目标 DSH 版本、SDK 与真实接口已核验，并记录核验方式与日期。
2. 权限、凭据、数据生命周期与失败模式写明可判定行为。
3. 配置 schema、导出面与兼容策略明确，未定项列入待确认。
4. 测试矩阵覆盖正常、异常、并发与退出路径。
5. 关联需求与验收条目可追溯，不新增未批准范围。

未满足时不创建 `package.json`，也不把目录状态改为“可用”。

## 6. 维护约定

- 模块新增、装载形态和跨模块设计变化更新索引；单模块实现、验证和未验项维护在 §2.2 链接指向的模块记录，不在索引复写。实现与设计不一致时，先核对并更新设计。
- 模块设计不复制网关、IAM 等外部契约字段，使用相对链接引用。
- 模块设计编号复用对应域编号；无域编号的组合包使用 `DESIGN` 系列。
- 设计优先复用企业既有资产（CLI、制品库、审批单、身份能力）；确需自建时写明既有资产为何不适用。
- 设计实现前必须核验目标接口；无法核验的接口形状标注"待实测"。
- 增益不明确、需用户确认的选项单列保留，不阻塞主链路实现。
- 新增模块先在本表登记，再创建目录与设计文档。
