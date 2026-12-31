---
name: verify-app-regressions
description: 验证 Heluo Forge 缺陷修复的实际用户场景。适用于小原 Work 桌面端、DSH 插件和员工包涉及装配、普通用户权限、系统交互或企业 IAM 的回归与交付验收；不用于制包、发版资产核对或已投放实例的运行恢复。
---

# Heluo Forge 回归与交付验收

## 选择验证入口

- 从用户实际入口记录运行身份、触发动作、期望结果与副作用；修复验证用同一判据对照未修版与修复版，并补测相邻入口与失败恢复（[缺陷修复与防回归](../../../AGENTS.md#41-缺陷修复与防回归)）。
- 从受影响模块与调用方既有测试开始（[检查命令](../../../CONTRIBUTING.md#7-检查命令)）；组合装配跑[隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs)；跨包契约、共享持久化或权限门禁跑全量检查（[验证流程](../../../AGENTS.md#71-阶梯式验证流程)）。
- 员工制品与安装后行为用目标架构与普通员工入口实测（[成品与桌面联调](references/installed-app-testing.md)）；macOS 本地模拟 IAM 走 [mock-iam-testing](../mock-iam-testing/SKILL.md)。
- 正式 `vX.Y.Z` 制品须从普通员工视角逐项验收全部内置默认启用功能与各页 UI 满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)开箱即用与 UI 零困扰红线；任一不达标即阻断发布。

## 记录验收状态

- 记受测提交/制品、系统架构、操作者、依赖环境、判据与实际观察。真实企业 IAM 须用目标网络与获准测试账号实测；仅完成模拟时保持待测并写明缺项。
- 授权范围内回写对应模块记录（[模块实测入口](../../../docs/design/README.md#22-实现与验证入口)）、Issue 与 PR；发现新缺陷需新建 Issue 时先按[创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr)排查。可见变更按 [changelog-entry](../changelog-entry/SKILL.md) 写碎片。
