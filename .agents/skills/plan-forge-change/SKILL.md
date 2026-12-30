---
name: plan-forge-change
description: 将 Heluo Forge 仓库需求、设计变更或待界定的 Issue 整理成可实施任务，并规范新建或补全 Issue 前对已有 Issue 与 PR 的强制审查。用于明确范围、方案和验收条件；不用于执行实施、提交 PR 或运行取证。
---

# Heluo Forge 需求与设计

## 界定工作项

### 创建 Issue 前审查已有 Issue 与 PR

- **强制前置检索**：新建任何 Issue 前，必须先检索并审查仓库当前已有的 **Issue（open 及近期 closed）** 与 **PR（open、draft 及近期 merged/closed）**，并对照当前实现与文档证据，核实是否存在同源问题、在途修复、关联拆分或历史决策（例如用 `gh issue list --state all` 与 `gh pr list --state all` 按关键词、模块名、错误码或标签排查，并阅读命中的 Issue/PR 正文与关键评论）。
- **分流处置**：
  - 存在未关闭的同源 Issue 或在途 PR（open / draft）：优先沿用已有 Issue 或关联在途 PR，补充复现证据、影响范围或上下文，**禁止重复新建 Issue**；
  - 存在近期关闭的 Issue 或已合并/关闭的 PR：先核对当前问题属于回归、遗漏场景还是新需求，在正文引用原 Issue/PR 编号并写明差异后，再决定重开或新建；
  - 确认无重复且确需新建：只读评估交付建议或草稿，在授权范围内按模板新建，并在「参考资料」中写明本次审查过的相关 Issue/PR 编号及边界区分（未命中相关项时显式注明「已检索当前 Issue 与 PR，未发现同源项」）。 [缺陷模板](../../../.github/ISSUE_TEMPLATE/defect.md) · [任务模板](../../../.github/ISSUE_TEMPLATE/task.md) · [设计变更模板](../../../.github/ISSUE_TEMPLATE/design-change.md)
- **无法检索时不得直建**：若因离线或权限限制无法检索远端 Issue 与 PR，仅交付只读 Issue 草稿并标注「待核查当前已有 Issue 与 PR 后创建」，不得跳过审查直接新建。
- **创建 Issue 必须纳入里程碑**：新建任何 Issue 前，必须先查询当前开放里程碑（`gh api 'repos/hrygo/heluo-forge/milestones?state=open'`），结合优先级、中国节假日与有效工作日排期，在创建时通过 `--milestone "<里程碑标题>"` 显式归入对应里程碑，**禁止创建无里程碑的游离 Issue**。子 Issue 默认与所属 Epic 里程碑一致（确需跨期拆分时须在正文说明）；若无匹配开放里程碑或无法查询远端里程碑，须先停下交付草稿并请用户确认里程碑安排，不得留空创建。

### 确认范围、宪法准入与冲突

- 确认操作者、触发场景、影响和预期结果。
- 以需求基线判断范围，以当前模块记录核对能力已验证到哪一层。 [范围基线](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源) · [模块实测入口](../../../docs/design/README.md#22-实现与验证入口)
- **宪法与分级准入核验**：涉及新增平台机制、能力接入或扩展插件时，对照[平台化拓展指导纲领](../../../docs/architecture/platform-extensibility-charter.md)核验 R1–R12、“三不做”边界及 L0–L3 阶梯（能以 L0/L1/L2 解决的不封装 L3 插件）；拟默认内置启用者须同时满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的开箱即用与 UI 零困扰红线。
- 遇到范围、契约或接口冲突，记录各自依据、适用版本和影响，提出需要裁定的选择。

## 形成可实施方案

- 按内容归属起草或更新正文。跨域职责和 ADR 写架构，外部字段与错误语义写契约，单模块行为写模块设计，顺序与门禁写实施计划。 [内容归属](../../../docs/README.md#62-内容归属与冲突处理)
- 新增模块进入实现前按设计索引的完成判据核验目标 DSH 和准入。 [设计完成判据](../../../docs/design/README.md#5-完成判据)
- 交付可直接实施的方案时，列出受影响的相对路径和调用方、各处行为变化及可独立验证的步骤。标明开工前须裁定的选择和可在验收时补齐的环境证据。
- 涉及外部 CLI、伴随包或其他非核心运行时依赖时，方案必须遵守安装与启动主路径零额外阻塞约束，明确采用后台异步、用户主动唤起或使用时按需加载，不得塞入安装或首启同步主路径。 [安装与启动主路径零额外阻塞](../../../AGENTS.md#4-工程实现与代码修改约定) · [插件规范 P12](../../../docs/engineering/dsh-plugin-conventions.md#312-p12-安装与启动主路径零额外阻塞)
- 涉及新增或调整聊天工具（`ctx.tools.register(...)`）或随员工包分发的 `SKILL.md` 时，方案须遵守[常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)（`CORP-DSH-ENG-006`），写明 `./resident-context` 纯导出归属、冷热分层边界及对 `office`/`dev` 双分区常驻预算的影响（到期后净零和、零豁免）。
- 涉及新增或改版插件前端 UI、设置项、侧栏工作台或对话轻交互时，方案须对照[插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）与[产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）明确 S1–S6 载体选型、[全局 UI 注册表](../../../scripts/lib/ui-registry.mjs)中的唯一槽位 `order`/配对图标/样式前缀登记，以及基于 [@heluo/forge-ui](../../../packages/forge-ui/README.md) 构建期静态内联、`createSessionHandoffStore`（[插件规范 P13](../../../docs/engineering/dsh-plugin-conventions.md#313-p13-跨新会话保持右侧来源子页面定位与发送引导)）与 `@heluo/forge-ui/testing` 8 项自动化 UI 守卫的验收判据。
- 把验收写成角色、入口、动作和可观察结果；涉及企业外部接口时写明提供方确认或目标环境实测的缺项。
- 受控文档按实际决策记录代拟、审核和批准状态，并遵守[终态语态](../../../AGENTS.md#22-文档终态与事实化表述默认)。 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界)
