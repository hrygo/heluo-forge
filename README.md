# 小芳办公（XiaoFang Work）

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-xiaofang/lockup-horizontal-dark.svg">
  <img src="docs/assets/readme-xiaofang/lockup-horizontal-light.svg" align="right" width="224" alt="小芳办公字标">
</picture>

**给每位员工的企业 AI 工作台**

从一封邮件、一项待办或一条研发 Issue 开始，在同一处找齐资料、整理下一步、核对结果。小芳办公把个人助理与企业工具放进同一个工作台，按岗位接入团队规范和业务系统，让日常办公与研发交付都能沿着任务推进。

[当前进展](#当前进展) · [产品方向](#产品方向) · [产品路线图](#产品路线图) · [价值主张](#价值主张)

[5 分钟上手](docs/assets/enablement/employee-quickstart-card.md) · [阅读产品手册](docs/product-manual.md)

## 当前进展

> [!NOTE]
> **小芳办公处于企业预览阶段。** 截至 2026 年 12 月 2 日，最新草稿构建 `v0.1.24` 已产出 macOS（Apple 芯片）、Windows（x64）和 Linux（ARM64、x64）安装包，用于内部构建验证。正式交付以目标终端、企业接入和再分发许可核验为前提。[版本标签](https://github.com/hrygo/heluo-forge/tags) · [桌面交付条件](docs/design/services/desktop-shell.md)

| 进展 | 当前验证范围 |
| --- | --- |
| **桌面分发与升级** | 主干已合入内网下载站打包、可配置的应用内更新和跨版本启动恢复。目标终端的成品安装与升级按试点清单验收。[内网分发](https://github.com/hrygo/heluo-forge/pull/598) · [升级恢复](https://github.com/hrygo/heluo-forge/pull/604) |
| **员工首次启用** | 引导覆盖企业登录、首选模型和首项任务。macOS 隔离环境通过模拟企业服务验证了从登录到首条回复，真实企业 IAM 和模型网关接入仍待实测。[启用旅程](docs/design/employee-activation-journey.md) · [试点验收记录](https://github.com/hrygo/heluo-forge/issues/585) |
| **研发工作台** | DOP 工作台已有待办和进展聚合、需求查阅与草稿准备功能，并通过隔离验证。DevOps 与 Gitee 接入以只读查询为基线，企业服务和研发 CLI 仍需联调。[研发工作台记录](docs/design/plugins/forge-devops-workbench.md#实现与验证记录) · [研发接入记录](docs/design/README.md#22-实现与验证入口) |
| **技能发现与管理** | 技能管理器可独立安装。本地全局和项目技能管理、Nacos 公共技能库搜索与完整资源下载已有本机验证。企业 Nacos 的版本与访问权限需在目标环境核验。[技能管理器验证记录](docs/design/verification/forge-skills-manager.md) |
| **专家智能体** | 专家目录、对话中 `@` 选择专家与任务状态卡已有本地实现，授权流程已通过合成环境验证。目标终端交互、企业 IAM 换票和真实 Delegra 接入待实测。[专家验证记录](docs/design/verification/forge-experts.md) |

## 产品方向

### 把往来整理成下一步

准备项目周会时，你可以请助理找出相关邮件，按责任人和截止时间归纳待办，附上原文出处并起草回复。邮件入口对接 Coremail，实际可用范围取决于安装与邮箱授权。发送 Agent 草稿前，由你核对收件人、正文和附件并批准。[邮件接入](https://github.com/hrygo/heluo-forge/issues/155)

### 把一条 Issue 推进到交付

从关联变更、代码仓库和验收条件开始，助理查找已有依据，按团队 Skill 组织实现、本地验证和审查。你根据实际代码版本和验证结果验收。研发接入以只读查询为当前基线，受控写入已有本地实现。企业侧开放范围以 IAM 身份、服务端权限和联调验收为准。分支推送和 DOP 状态流转在对应确认规则启用后由你逐次确认。[研发场景与验收范围](docs/requirements/requirements-baseline.md#23-issue-交付模型与受控研发目标需求已确认)

### 让团队规范进入日常工作

在同一个入口管理全局与项目技能，按任务找到团队提供的规范、模板或检查方法。技能管理器可检索并下载企业技能库中的完整资源，下载后由你选择启用。[技能管理说明](packages/forge-skills-manager/README.md)

## 产品路线图

- **首期试点与终端验收。** 重点验证 Windows 和银河麒麟 ARM 上的自助安装、企业登录、模型调用及首项真实研发任务。macOS 纳入平台验证，统信 UOS 等目标终端按各自环境取证。[推广实施方案](docs/plans/rollout-plan.md)
- **个人记忆与办公协同。** 规划由员工管理个人记忆和使用权限。企业 IM 同事沟通、从 IM 向本人桌面助理交办任务，以及在授权范围内查询 OA 信息，分别推进。[个人记忆方案](docs/requirements/employee-assistant-memory-proposal.md) · [企业 IM 方案](docs/requirements/enterprise-collaboration-chat-proposal.md) · [远程交办](https://github.com/hrygo/heluo-forge/issues/240) · [OA 接入](https://github.com/hrygo/heluo-forge/issues/241)
- **企业能力获取。** AIHUB 面向员工提供工具和技能目录，Nacos 承担 MCP 服务与技能的注册和发现，工作台通过原生市场按需获取企业扩展。可发现、可安装和可调用的范围按企业接入结果开放。[能力分发设计](docs/design/plugins/forge-market.md)

产品蓝图展示目标体验。各能力的验证范围见[当前进展](#当前进展)和[逐模块验证记录](docs/design/README.md#22-实现与验证入口)。

![小芳办公产品全景蓝图](docs/assets/readme-xiaofang/product-blueprint.svg)

## 价值主张

**沿用企业已有的身份与权限。** 员工通过企业身份入口登录，模型准入和配额由企业网关管理，业务系统校验各自的资源权限。关键操作按企业策略执行确认与审计。[企业接入与信任边界](docs/architecture/platform-architecture.md#41-系统责任与信任边界)

**把团队知识留在可复用的技能与工具里。** 工作台通过公开扩展机制按岗位装配能力。企业工程规范可沉淀为 Skill，业务工具通过标准接口接入，模型和桌面体验升级时仍可复用这些能力。[架构与价值取向](docs/architecture/platform-architecture.md#31-能力价值的时效性)

![小芳办公价值主张矩阵](docs/assets/readme-xiaofang/value-proposition-matrix.svg)

## 了解更多

| 你想了解 | 阅读入口 |
| --- | --- |
| 第一次打开工作台 | [5 分钟上手卡片](docs/assets/enablement/employee-quickstart-card.md) · [首日任务指南](docs/assets/pilot/day1-golden-paths.md) |
| 员工场景与产品范围 | [产品手册](docs/product-manual.md) · [需求与场景基线](docs/requirements/requirements-baseline.md) |
| 团队如何接入与共建 | [总体架构](docs/architecture/platform-architecture.md) · [团队 Skill 共建指南](docs/assets/enablement/skill-authoring-guide.md) · [安全说明](SECURITY.md) |
| 实现、验收与参与 | [逐模块验证记录](docs/design/README.md#22-实现与验证入口) · [文档总览](docs/README.md) · [贡献指南](CONTRIBUTING.md) |
| 视觉形象与设计规范 | [品牌视觉手册](docs/assets/branding/cyber-long/index.html) |

仓库的包元数据采用 `UNLICENSED`。使用与分发须遵循适用许可及企业要求。
