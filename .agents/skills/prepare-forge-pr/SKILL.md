---
name: prepare-forge-pr
description: 准备或更新 Heluo Forge 同仓 PR，核对 Issue 关联、提交验签、最新必需检查和评审阻塞；不用于需求设计、缺陷回归取证或制包发版。
---

# Heluo Forge PR 与 CI 交付

## 提交与 PR

- 核对任务分支、基线与差异，使提交、检查与验收记录对应同一变更。
- 用户或运维可见变更按 [changelog-entry](../changelog-entry/SKILL.md) 在 `changelog.d/` 写碎片（纯内部改动用 `no-changelog` 标签与 `CHANGELOG_PR_LABELS=no-changelog pnpm check`）；推送前完成全量验收与单独验签（[验证流程](../../../AGENTS.md#71-阶梯式验证流程)）。
- PR 正文按 [PR 模板](../../../.github/PULL_REQUEST_TEMPLATE.md) 填写范围、实测与未验项，并独立一行写 `Closes #编号` 或 `Part of #编号`。尚无 Issue 时先按 [创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr) 核查再建。创建或更新 PR 后跑 `pnpm pr:check`。
- 涉聊天工具、随包 `SKILL.md` frontmatter 或 `config/resident-context-budget.json` / `config/resident-context.baseline.json` 时，推送前跑 `pnpm run check:context` 核对 `Baseline vs PR Delta`；该两份配置受 `.github/CODEOWNERS` 保护，严禁篡改本分支 `config/resident-context.baseline.json` 绕过门禁。
- 遇 `parent-tree does not match`、缺签或更新 PR 基线时，按本地重放、钩子重签、复验与 `--force-with-lease` 处理，**严禁在网页端更新基线**（[PR 分支重签 SOP](../../../scripts/sensitive-scan/README.md#updating-a-pull-request-branch)）。

## 检查与审查

- 用 `gh pr checks <PR号> --required` 核对确切 PR head 与目标基线（[GitHub Actions 核对](../../../CONTRIBUTING.md#71-github-actions)）；定位失败作业或有条件跳过原因后再重试。
- 更新待审 PR 前核对是否触发外部评审；评论、回复、resolve 及外部评审触发按 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界) 执行。
- 评审发现与发 RC 统一按 [review-forge-pr](../review-forge-pr/SKILL.md) 执行。获准合并前核对确切待合入提交、必需检查、未解讨论与批准状态。
