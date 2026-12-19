---
name: verify-app-regressions
description: 验证 Heluo Forge 缺陷修复的实际用户场景。适用于小原 Work 桌面端、DSH 插件和员工包涉及装配、普通用户权限、系统交互或企业 IAM 的回归与交付验收；不用于制包、发版资产核对或已投放实例的运行恢复。
---

# Heluo Forge 回归与交付验收

## 选择验证入口

- 从用户实际入口记录运行身份、触发动作、期望结果和副作用。 [缺陷修复与防回归](../../../AGENTS.md#41-缺陷修复与防回归)
- 验证缺陷修复时，用同一判据对照未修版与修复版，沿共用调用链补测相邻入口和失败恢复。无法复现时记录具体环境差异和待核实点。
- 用仓库锁定的 Node.js 和 pnpm，从受影响模块与直接调用方的既有测试开始。 [检查命令](../../../CONTRIBUTING.md#7-检查命令)
- DSH 组合装配使用隔离 Host 回归。 [隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs)
- 源码修复涉及跨包契约、共享持久化或权限门禁时，验收包含全量检查。 [验证流程](../../../AGENTS.md#71-阶梯式验证流程)
- 验收产生的用户或运维可感知变更按 [changelog-entry](../changelog-entry/SKILL.md) 写 `changelog.d/` 碎片，并在交付前通过 `pnpm check`（含 `check:pr`）。
- 验收员工制品或安装后行为时，用指定制品、目标架构和普通员工入口验证。 [成品与桌面联调](references/installed-app-testing.md)
- 桌面首启、同源链接、系统剪贴板和 IAM 分别按相关场景取证；macOS 本地模拟 IAM 的入口选择、运行期补丁、密钥预置和排障按 [mock-iam-testing](../mock-iam-testing/SKILL.md)。
- **正式版本开箱即用与 UI 零困扰验收**：验收拟打正式 `vX.Y.Z` 标签的制品时，按[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)从普通员工视角逐项验证全部内置默认启用功能与各页 UI；任一项不达标即阻断正式发布。

## 记录验收状态

- 每项记录受测提交或制品、系统和架构、操作者、依赖环境、判据及实际观察，并复用仍与受测版本和场景匹配的证据。
- 真实企业 IAM 用目标网络、真实服务和获准的员工测试账号实测；仅完成模拟时，真实场景保持待测并写明所缺条件。
- 在授权范围内将实现与验证状态回写对应模块记录和验收结论。Issue 写复现与结果，PR 写受测提交与证据，SOP 写可复跑步骤。验收中发现新缺陷需新建 Issue 时，必须先按 [创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr) 排查既有 Issue 与在途 PR，避免重复登记。 [模块实测入口](../../../docs/design/README.md#22-实现与验证入口)
- CI、合并、发布和其他远端写入按本次授权与仓库门禁执行。
