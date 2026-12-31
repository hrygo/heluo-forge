---
name: operate-forge-rollout
description: 核对 Heluo Forge 试点上线、扩量和运行恢复条件。用于已投放实例的异常排查、升级、回滚和运营证据回写；不用于缺陷修复回归或制包发版。
---

# Heluo Forge 试点与运行恢复

## 核对目标环境

- 绑定拟投放版本、制品摘要、架构与试点批次。全员投放正式 `vX.Y.Z` 前核对制版验收记录已确认所有默认启用功能满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)开箱即用与 UI 零困扰红线。
- 按[试点准入证据](../../../docs/plans/rollout-plan.md#46-g0g3-门禁证据与负责-签署角色)核对目标环境证据、批准、观察窗口与指标分母；构建或模拟仅作定位，不替代准入。
- 运行故障先核对安装版本、入口、运行用户与 profile，再查 Host、IAM 或下游首个失败点。活跃 Host 用同源 `GET /api/forge-iam/session` 或 `ctx.iam.getSession()` 核验会话（离线 `heluo-forge auth whoami --json` 仅作本地快照，见[同源接口](../../../packages/forge-core-iam/docs/credential-access.md#32-dsh-同源页面http) · [Host 接口](../../../packages/forge-core-iam/docs/credential-access.md#33-dsh-host-插件宿主服务)）。

## 恢复与回写

- 升级、退出或回滚前核对恢复目标批准、制品/配置/数据条件。缺少已验证恢复步骤时保留现场与只读证据，在隔离环境验证后再按授权操作（[运维索引](../../../docs/operations/README.md)）。
- **结果未知时先对账**当前版本、会话与持久化状态再重试（[退出与恢复判据](../../../docs/plans/rollout-plan.md#47-试点运行止损退出与恢复)）。
- 恢复后复测原故障入口及身份、策略、审计门禁并记耗时与影响。脱敏证据归档对应记录；确需新建 Issue 时先按[创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr)排查。证据缺口保持待测（[证据等级](../../../docs/README.md#66-状态词与证据等级)）。
