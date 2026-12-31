---
name: plan-forge-change
description: 将 Heluo Forge 仓库需求、设计变更或待界定的 Issue 整理成可实施任务，并规范新建或补全 Issue 前对已有 Issue 与 PR 的强制审查。用于明确范围、方案和验收条件；不用于执行实施、提交 PR 或运行取证。
---

# Heluo Forge 需求与设计

## 界定工作项

### 创建 Issue 前审查已有 Issue 与 PR

- **强制前置检索**：新建任何 Issue 前先用 `gh issue list --state all` 与 `gh pr list --state all` 排查同源 **Issue（open 及近期 closed）** 与 **PR（open / draft / 近期 merged 或 closed）**，并阅读命中项正文与关键评论。
  - 有未关闭同源 Issue 或在途 PR：优先沿用补充，**禁止重复新建**。
  - 有近期关闭 Issue 或已合并/关闭 PR：核对属回归、遗漏还是新需求，在正文引用原编号并写明差异后决定重开或新建。
  - 确认无重复：按模板新建并在「参考资料」写明已检索编号与边界（无命中写「已检索当前 Issue 与 PR，未发现同源项」）：[缺陷模板](../../../.github/ISSUE_TEMPLATE/defect.md) · [任务模板](../../../.github/ISSUE_TEMPLATE/task.md) · [设计变更模板](../../../.github/ISSUE_TEMPLATE/design-change.md)。
- **离线/无权限不得直建**：仅交付只读 Issue 草稿并标注待核查。
- **必须纳入开放里程碑**：先查 `gh api 'repos/<owner>/<repo>/milestones?state=open'`（本仓默认 `hrygo/heluo-forge`），创建时传 `--milestone "<标题>"`，**禁止创建无里程碑的游离 Issue**；无匹配里程碑或无法查询时停下交付草稿并请用户确认。

### 确认范围、宪法准入与冲突

- 明确操作者、触发场景、影响与预期结果；以[范围基线](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源)与[模块实测入口](../../../docs/design/README.md#22-实现与验证入口)核对边界与验证层级。
- 涉及新增平台机制、能力接入或扩展插件时，对照[平台化拓展指导纲领](../../../docs/architecture/platform-extensibility-charter.md)核验 R1–R12、“三不做”及 §5.2 能力阶梯（L0 目录 → L3 市场插件，L0–L2 可解不封 L3 插件）；拟默认内置启用须满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)红线。
- 遇范围、契约或接口冲突时列明各自依据、适用版本与影响，提交裁定选项。

## 形成可实施方案

- 按[内容归属](../../../docs/README.md#62-内容归属与冲突处理)更新正文；新增模块进入实现前满足[设计完成判据](../../../docs/design/README.md#5-完成判据)。
- 列出受影响相对路径与调用方、行为变化、可独立验证步骤、开工前待裁定项及验收期可补环境证据。
- 涉及外部 CLI、伴随包或非核心依赖时遵守[安装与启动主路径零额外阻塞](../../../AGENTS.md#4-工程实现与代码修改约定)（[插件规范 P12](../../../docs/engineering/dsh-plugin-conventions.md#312-p12-安装与启动主路径零额外阻塞)）。
- 涉及新增或调整 `ctx.tools.register(...)` 或随包 `SKILL.md` 时，遵守[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)，明确 `./resident-context` 归属、冷热分层与双分区预算影响。
- 涉及前端 UI、设置项、工作台或对话轻交互时，对照[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)、[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)明确 UI 载体 `S1–S6`（见 `plugin-ui-framework.md`，勿与需求基线业务场景编号混淆）、[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)登记项，以及 [@heluo/forge-ui](../../../packages/forge-ui/README.md) 静态内联、`createSessionHandoffStore`（[插件规范 P13](../../../docs/engineering/dsh-plugin-conventions.md#313-p13-跨新会话保持右侧来源子页面定位与发送引导)）与 `@heluo/forge-ui/testing` 8 项守卫验收判据。
- 验收写成角色、入口、动作与可观察结果（标注企业外部接口待验缺项）。受控文档遵守[终态语态](../../../AGENTS.md#22-文档终态与事实化表述默认)与[仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界)。
