---
name: verify-app-regressions
description: 验收 Heluo Forge 运行态缺陷修复与桌面交付制品：覆盖用户入口回归、三端安装包首启与覆盖升级、企业 IAM 实机联调及 macOS 本地模拟 IAM（run-installed-mock-iam.mjs）；不用于源码编写、CI 打 tag 制包或在服生产实例恢复。
---

# Heluo Forge 回归与交付验收

## 选择验证入口

1. **源码与隔离 Host 组合回归**：从用户实际入口记录运行身份、触发动作、期望结果与副作用；修复验证用同一判据对照未修版与修复版并补测失败恢复（[AGENTS.md §4.1](../../../AGENTS.md#41-缺陷修复与防回归)）。组合装配跑[隔离 Host 回归](../../../tests/forge-enterprise-host.test.mjs)，跨包契约或权限门禁跑全量检查（[AGENTS.md §7.1](../../../AGENTS.md#71-阶梯式验证流程)）。
2. **三端桌面成品安装、首启、覆盖换版与真实 IAM**：按[成品与桌面联调](references/installed-app-testing.md)用目标架构与普通员工入口实测 DMG / DEB / NSIS 安装、回滚归档准备、企业 IAM 登录与受管模型对话。
3. **macOS 已安装包本地模拟 IAM 与网关**：按[macOS 本地模拟 IAM 验收](references/macos-mock-iam.md)用 `run-installed-mock-iam.mjs` / `mock-iam-gateway.mjs` 验收登录、MFA、令牌续期、对话与退出，并按排障表处理常见阻断。
4. **正式 `vX.Y.Z` 红线终验**：从普通员工视角逐项核验内置默认启用功能与各页 UI 满足 [AGENTS.md §1](../../../AGENTS.md#1-工程定位与边界) 的开箱即用与 UI 零困扰红线；任一不达标即阻断发布。

## 记录验收状态

- 记受测提交/制品、系统架构、操作者、依赖环境、判据与实际观察；真实企业 IAM 须在目标网络用获准测试账号实测，仅完成模拟时保持待测并写明缺项（结论标「mock 通过（本机模拟）」）。
- 授权范围内回写对应模块实测记录（[模块实测入口](../../../docs/design/README.md#22-实现与验证入口)）、Issue 与 PR；发现新缺陷需新建 Issue 时先走[创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr)，可见变更碎片与 PR 交付走 [prepare-forge-pr](../prepare-forge-pr/SKILL.md)。
