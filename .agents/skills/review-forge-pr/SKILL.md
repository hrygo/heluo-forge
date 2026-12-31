---
name: review-forge-pr
description: 对 Heluo Forge 同仓 PR 执行只读代码与文档审查，按改动面路由五层宪法（L0–L4）与纲领能力阶梯真源、判定 P0–P3 严重度并在违例时发 RC（Request Changes）。用于 PR 评审、复核整改与自动审查；不用于修改代码、签发提交或制包发版。
---

# Heluo Forge 代码与文档审查

## 评审边界

- 默认只读，不直接改动被审分支；评论、回复、resolve 与发 RC 按 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界) 执行。
- 以当前差异、可复跑测试与核验过的运行证据为准；只审本次变更面及直接受影响的共用接口、契约与调用方。

## 按改动面路由

只挂载本次差异命中的真源条款：

| 改动面 | 必查真源 |
|---|---|
| 需求、平台机制、新增扩展、默认启用 | [需求基线](../../../docs/requirements/requirements-baseline.md#2-范围边界唯一真源) · [平台化拓展指导纲领](../../../docs/architecture/platform-extensibility-charter.md)（R1–R12、“三不做”、§5.2 能力阶梯 L0–L3、§3 第 3 条） |
| `@heluo/forge-*` 插件、补丁层、详情页、UI 入口、`packages/forge-ui` | [DSH 插件高阶规范](../../../docs/engineering/dsh-plugin-conventions.md)（P1–P13 与 §4 复核清单） · [插件统一 UI 框架规范](../../../docs/design/plugin-ui-framework.md) · [产品 UI 设计规范](../../../docs/design/ui-design-guidelines.md) · [@heluo/forge-ui](../../../packages/forge-ui/README.md) · [全局 UI 注册表](../../../scripts/lib/ui-registry.mjs) · [纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先) |
| 员工身份、凭据、SQLite、安全边界 | [AGENTS.md §4](../../../AGENTS.md#4-工程实现与代码修改约定) · [凭据接入指南](../../../packages/forge-core-iam/docs/credential-access.md) · [SQLite 规范](../../../docs/engineering/sqlite-storage-conventions.md) |
| 工程检查器、守卫脚本、`services/market-index/aihub-gate.mjs` | [工程检查与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci) · [插件规范 P9](../../../docs/engineering/dsh-plugin-conventions.md#39-p9-每条要求都要有一条会失败的判据)（变异反证、单一真源与静态层落位） |
| 发布配置、工作流、制包、`vX.Y.Z` 正式标签 | [私有配置规范](../../../docs/engineering/env-and-private-config-conventions.md) · [工程检查与发布约定](../../../docs/engineering/development-conventions.md#6-检查与-ci) · [纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先) |
| 架构、契约、受控文档、技能 | [宪法分层总览 L0–L4](../../../docs/README.md#211-宪法与治理分层总览) · [AGENTS.md §2.2](../../../AGENTS.md#22-文档终态与事实化表述默认) · [文档编写约定](../../../docs/README.md#6-编写约定) |
| `ctx.tools.register(...)`、`toolsSvc.register(...)`、`resident-context.*`、`packages/*/skills/*/SKILL.md` frontmatter、`config/resident-context-budget.json`、`config/resident-context.baseline.json` | [常驻上下文 FinOps 规范](../../../docs/engineering/resident-context-finops-conventions.md)（5 项 P1 + 1 项 P2） |
| 缺陷修复与回归用例 | [AGENTS.md §4.1](../../../AGENTS.md#41-缺陷修复与防回归) |
| 所有 PR（默认） | [changelog-entry](../changelog-entry/SKILL.md)（核对 `changelog.d/` 碎片或 `no-changelog` 标签） |

## 严重度与结论映射

| 级别 | 判据 | 审查动作 |
|---|---|---|
| **P0** | 凭据/敏感信息泄露、绕过 `forge-iam` 或越权放行、破坏受保护分支/签发链 | 阻塞，`Request Changes` |
| **P1** | 违背 R1–R12 / P1–P13 铁律、正式 `vX.Y.Z` 默认启用不满足开箱即用或 UI 造成困扰、缺回归/契约破坏、双主题对比度不达标或裸写颜色、`@heluo/forge-ui` 运行期耦合（进入 runtime 依赖或产物残余 import）、品牌称谓错写扩散、改动 `forge-ui` 未重编下游 `lib/client.js`、缺 8 项 UI 守卫或 P13 会话承接回退首页、触犯常驻上下文 FinOps P1 条例（Schema 退化/删反面边界/掏空技能触发/缺哈希单测/缺 Delta 归因） | 阻塞，`Request Changes` |
| **P2** | 违背 DRY/SOLID 造成明显维护债、单源重复漂移、缺失非关键边界测试 | 非阻塞评论 |
| **P3** | 命名、可读性或局部表达优化建议 | 非阻塞评论 |

存在任一 **P0 / P1** 时，授权范围内执行 `gh pr review <PR号> --request-changes --body "<含四要素说明>"`，整改复核通过前禁止合入；无 P0 / P1 且证据齐备时按授权 `COMMENT` 或 `APPROVE`。

## 输出契约

每条阻塞意见（P0 / P1）必须写明四要素：**位置**（相对路径与行号/配置键）、**条款**（单一真源章节/编号）、**影响**（可观察后果）、**最小整改**（通过复核的最小改动或补证）。
