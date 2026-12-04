# 小芳办公（XiaoFang Work）

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-xiaofang/lockup-horizontal-dark.svg">
    <img src="docs/assets/readme-xiaofang/lockup-horizontal-light.svg" width="320" alt="小芳办公字标">
  </picture>
</p>

**给每位员工的企业 AI 工作台。** 从一封邮件、一项待办或一条研发 Issue 出发，在同一个工作台找齐资料、整理下一步并核对结果。复用企业身份与模型服务，按岗位接入团队技能和业务工具。

[快速开始](#快速开始) · [当前进展](#当前进展) · [产品手册](docs/product-manual.md)

> [!NOTE]
> **企业预览阶段。** 试用需要获授权的员工包、企业账号和接入环境。[试点验收记录](https://github.com/hrygo/heluo-forge/issues/585)

## 快速开始

1. 从试点团队获取对应平台的安装包，安装后打开工作台。
2. 完成企业统一登录，选择已获授权的企业模型。[5 分钟上手卡片](docs/assets/enablement/employee-quickstart-card.md)
3. 选一项岗位任务开始，例如整理会前邮件或梳理 Issue 的验收条件。[首日任务指南](docs/assets/pilot/day1-golden-paths.md)

评估企业接入时，可先查阅[部署说明](deploy/README.md)。

## 产品方向

### 把往来整理成下一步

在已授权的邮箱中找出相关邮件，按责任人和截止时间整理待办，附上原文出处并起草回复。发送草稿前，由你核对收件人、正文和附件并批准。[邮件接入](https://github.com/hrygo/heluo-forge/issues/155)

### 把一条 Issue 推进到交付

从关联变更、代码仓库和验收条件入手，按团队 Skill 推进实现、本地验证和独立审查，最终对照实际代码版本验收。

研发系统目前以只读查询为接入基线。受控写入已有本地实现，实际开放范围由 IAM 身份、服务端权限和联调验收确定。分支推送与 DOP 状态流转在对应规则启用后由你逐次确认。[研发场景与验收范围](docs/requirements/requirements-baseline.md#23-issue-交付模型与受控研发目标需求已确认)

### 让团队规范进入日常工作

集中管理全局与项目技能，按任务找到团队提供的规范、模板和检查方法。技能管理器可检索并下载企业技能库中的完整资源，下载后由你选择启用。[技能管理说明](packages/forge-plugin-skills-manager/README.md)

## 当前进展

2026 年 12 月 3 日核验，`v0.1.27` 草稿已产出 macOS（Apple 芯片）、Windows（x64）和 Linux（ARM64、x64）安装包，供内部构建验证。正式分发以目标终端、企业接入和再分发许可核验为前提。[版本标签](https://github.com/hrygo/heluo-forge/tags) · [桌面交付条件](docs/design/services/desktop-shell.md)

| 能力 | 已有证据 | 待验收 |
| --- | --- | --- |
| [桌面分发与升级](docs/design/services/desktop-shell.md) | 内网下载站打包、应用内更新和启动恢复已合入主干 | 目标终端成品安装与升级 |
| [员工首次启用](docs/design/employee-activation-journey.md) | macOS 隔离环境已模拟验证从企业登录到首条模型回复 | 真实企业 IAM 与模型网关 |
| [研发工作台](docs/design/plugins/forge-devops-workbench.md#实现与验证记录) | DOP 待办、进展、需求查阅与草稿准备已通过隔离验证 | DevOps、Gitee 与企业研发 CLI 联调 |
| [技能管理](docs/design/verification/forge-skills-manager.md) | 独立安装、本地技能管理与 Nacos 公共技能发现及下载已有本机验证 | 企业 Nacos 版本、访问权限与目标终端 |
| [专家智能体](docs/design/verification/forge-experts.md) | 专家目录、`@` 选择与任务卡已有本地实现，授权流程通过合成环境验证 | 目标终端交互、企业 IAM 换票与真实 Delegra 接入 |

[逐模块验证记录](docs/design/README.md#22-实现与验证入口)

## 价值主张

**沿用企业已有的身份与权限。** 企业身份入口负责登录，模型网关管理准入与配额，业务系统核验各自的权限。关键操作按企业策略确认并留痕。[企业接入与信任边界](docs/architecture/platform-architecture.md#41-系统责任与信任边界)

**把团队经验沉淀为可复用的技能和工具。** 用 Skill 承载团队规范，通过公开扩展机制连接业务工具，让模型或桌面升级后仍可复用这些能力。[架构与价值取向](docs/architecture/platform-architecture.md#31-能力价值的时效性)

<details>
<summary>展开价值主张矩阵</summary>

![小芳办公价值主张矩阵](docs/assets/readme-xiaofang/value-proposition-matrix.svg)

</details>

## 产品路线图

- **首期试点。** 在 Windows 和银河麒麟 ARM 上重点验证自助安装、企业登录、模型调用和首项真实研发任务。macOS 纳入平台验证，统信 UOS 等终端按目标环境取证。[推广实施方案](docs/plans/rollout-plan.md)
- **个人记忆与办公协同。** 规划支持员工自主管理个人记忆与使用权限。企业聊天、从 IM 向本人工作台交办任务和授权内 OA 信息处理分别推进。[个人记忆](docs/requirements/employee-assistant-memory-proposal.md) · [企业聊天](docs/requirements/enterprise-collaboration-chat-proposal.md) · [远程交办](https://github.com/hrygo/heluo-forge/issues/240) · [OA 接入](https://github.com/hrygo/heluo-forge/issues/241)
- **企业能力获取。** 企业能力目录由 AIHUB 汇集，Nacos 负责 MCP 服务与技能的注册和发现，原生市场提供扩展获取入口。实际开放范围按企业接入结果确定。[能力分发设计](docs/design/plugins/forge-market.md)

<details>
<summary>展开产品全景蓝图</summary>

![小芳办公产品全景蓝图，展示目标体验与企业接入关系](docs/assets/readme-xiaofang/product-blueprint.svg)

</details>

## 了解更多

- **产品与团队共建**　[需求与场景基线](docs/requirements/requirements-baseline.md) · [团队 Skill 共建指南](docs/assets/enablement/skill-authoring-guide.md) · [品牌视觉手册](docs/assets/branding/cyber-long/index.html)
- **架构与企业接入**　[总体架构](docs/architecture/platform-architecture.md) · [部署说明](deploy/README.md) · [文档总览](docs/README.md)
- **贡献与反馈**　[贡献指南](CONTRIBUTING.md) · [问题追踪](https://github.com/hrygo/heluo-forge/issues) · [安全报告](SECURITY.md)

## 许可

仓库的包元数据采用 `UNLICENSED`。使用与分发须遵循适用许可及企业要求。
