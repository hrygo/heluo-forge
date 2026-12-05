---
name: operate-forge-rollout
description: 核对 Heluo Forge 试点上线、扩量和运行恢复条件。用于已投放实例的异常排查、升级、回滚和运营证据回写；不用于缺陷修复回归或制包发版。
---

# Heluo Forge 试点与运行恢复

## 核对目标环境

- 绑定拟投放的版本、制品摘要、系统架构和试点批次。
- 按推广方案核对该阶段需要的目标环境证据、实际批准、观察窗口和指标分母。 [试点准入证据](../../../docs/plans/rollout-plan.md#46-g0g3-门禁证据与负责-签署角色)
- 已完成的构建或模拟可以用于定位；目标环境准入以实际记录为准。 [试点运行与止损](../../../docs/plans/rollout-plan.md#47-试点运行止损退出与恢复)
- 运行故障先核对实际安装版本、入口、运行用户和 profile，再查 Host、企业 IAM 或下游服务中首个失败点。
- 用目标 profile 的活跃 Host 核验会话；本地对照按 profile 选择 `--session web` 或 `--session desktop` 调用 `heluo-forge auth whoami --json`，读取 `status` 和 `signedIn`。 [终端交付](../../../deploy/clients/README.md)
- 隔离测试同时检查 profile 和对应凭据存储。 [身份接入与测试](../../../packages/forge-iam/docs/credential-access.md)

## 恢复与回写

- 执行获准的升级、退出或回滚前，核对恢复目标是否仍获准使用，以及匹配的制品、配置与数据恢复条件。
- 实际操作按适用且已验证的手册执行。 [运维索引](../../../docs/operations/README.md)
- 结果未知时先对账当前版本、会话和持久化状态，确认发生了什么再重试。 [退出与恢复判据](../../../docs/plans/rollout-plan.md#47-试点运行止损退出与恢复)
- 恢复后复测原故障入口与受影响的身份、策略和审计门禁，记录耗时和影响范围。
- 将事件、版本、影响和脱敏复现证据归到对应记录。 [文档事实与证据等级](../../../docs/README.md#66-状态词与证据等级)
- 现场修复的可复跑步骤写回适用手册；推广计划记录门禁结论和缺项。缺少目标环境或恢复证据时，保留相应场景待测。