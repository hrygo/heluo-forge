---
name: prepare-forge-pr
description: 准备或更新 Heluo Forge 同仓 PR，核对 Issue 关联、提交验签、最新必需检查和评审阻塞；不用于需求设计、缺陷回归取证或制包发版。
---

# Heluo Forge PR 与 CI 交付

## 提交与 PR

- 核对任务分支、基线和本次差异，使提交、必需检查和验收记录对应同一变更。
- PR 正文按模板描述范围、实测结果和未验项。 [PR 模板](../../../.github/PULL_REQUEST_TEMPLATE.md)
- 正文单独一行关联本仓库已有 Issue：完整解决使用 `Closes #编号`，部分完成使用 `Part of #编号`。
- 推送前用 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 核验 attestation。 [提交与更新流程](../../../CONTRIBUTING.md#3-变更流程)
- 出现 `parent-tree does not match`、缺签或确需更新 PR 基线时，核对分支归属与并发修改，按本地重放、钩子重签、复验与 `--force-with-lease` 的既有流程处理。 [PR 分支重签 SOP](../../../scripts/sensitive-scan/README.md#updating-a-pull-request-branch)

## 检查与审查

- 用 `gh pr checks <PR号> --required` 结合当前 PR head、目标基线和对应运行确认门禁。 [GitHub Actions 核对](../../../CONTRIBUTING.md#71-github-actions)
- 定位失败作业或验签，核对分流与有条件跳过的原因；修正原因或在确认暂态故障恢复后再重试。
- 就绪核查或原因分析以只读证据和恢复步骤交付。
- 执行任务分支更新时，以本次授权为准，并核查提交或正文更新后的结果。
- 审查结论用当前差异和可复跑证据核对；按任务要求处理评审意见。
- 合并前检查确切待合入提交、必需检查、未解决讨论和批准状态。合并、保护规则、评论和发版依各自的实际授权执行。 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界)