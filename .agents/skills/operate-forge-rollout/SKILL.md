---
name: operate-forge-rollout
description: 核对 Heluo Forge 试点上线、扩量和运行恢复条件。用于已投放实例的异常排查、升级、回滚和运营证据回写；不用于缺陷修复回归或制包发版。
---

# Heluo Forge 试点与运行恢复

## 核对目标环境

- 绑定拟投放的版本、制品摘要、系统架构和试点批次。
- 面向全员投放正式 `vX.Y.Z` 版本前，须核对制版验收记录已确认所有内置默认启用功能满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线；存在未达标项时严禁正式投放。
- 按推广方案核对该阶段需要的目标环境证据、实际批准、观察窗口和指标分母。 [试点准入证据](../../../docs/plans/rollout-plan.md#46-g0g3-门禁证据与负责-签署角色)
- 已完成的构建或模拟可以用于定位；目标环境准入以实际记录为准。 [试点运行与止损](../../../docs/plans/rollout-plan.md#47-试点运行止损退出与恢复)
- 运行故障先核对实际安装版本、入口、运行用户和 profile，再查 Host、企业 IAM 或下游服务中首个失败点。
- 在目标 profile 的活跃 Host 上用已认证的同源 `GET /api/forge-iam/session` 或宿主服务 `ctx.iam.getSession()` 核验会话。离线 `heluo-forge auth whoami --json` 读取桌面应用的会话（没有会话选项），取 `status` 和 `signedIn` 作本地对照。 [同源会话接口](../../../packages/forge-core-iam/docs/credential-access.md#32-dsh-同源页面http) · [Host 会话接口](../../../packages/forge-core-iam/docs/credential-access.md#33-dsh-host-插件宿主服务)
- 隔离测试同时检查 profile 和对应凭据存储。 [身份接入与测试](../../../packages/forge-core-iam/docs/credential-access.md)

## 恢复与回写

- 执行获准的升级、退出或回滚前，核对恢复目标是否仍获准使用，以及匹配的制品、配置与数据恢复条件。
- 实际操作按适用且已验证的手册执行。当前版本或目标环境缺少恢复步骤时，先保留现场和只读证据，记录所缺条件。获准后在隔离环境验证恢复路径，再按授权用于在服实例。 [运维索引](../../../docs/operations/README.md)
- 结果未知时先对账当前版本、会话和持久化状态，确认发生了什么再重试。 [退出与恢复判据](../../../docs/plans/rollout-plan.md#47-试点运行止损退出与恢复)
- 恢复后复测原故障入口与受影响的身份、策略和审计门禁，记录耗时和影响范围。
- 将事件、版本、影响和脱敏复现证据归到对应记录；故障排查后确需新建跟踪 Issue 时，必须先按 [创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr) 排查当前已有 Issue 与 PR。 [文档事实与证据等级](../../../docs/README.md#66-状态词与证据等级)
- 现场修复的可复跑步骤写回适用手册；推广计划记录门禁结论和缺项。缺少目标环境或恢复证据时，保留相应场景待测。
