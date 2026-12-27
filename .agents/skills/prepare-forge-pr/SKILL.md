---
name: prepare-forge-pr
description: 准备或更新 Heluo Forge 同仓 PR，核对 Issue 关联、提交验签、最新必需检查和评审阻塞；不用于需求设计、缺陷回归取证或制包发版。
---

# Heluo Forge PR 与 CI 交付

## 提交与 PR

- 核对任务分支、基线和本次差异，使提交、必需检查和验收记录对应同一变更。
- 所有非发版 PR 严禁直接修改 `CHANGELOG.md`，默认必须按 [changelog-entry](../changelog-entry/SKILL.md) 在 `changelog.d/` 新增变更碎片（纯内部改动经 `no-changelog` 标签受控豁免）；推送前必须运行 `pnpm check`（或 `pnpm check:static` 加受影响测试）按 `origin/main` 的 merge-base 到当前工作区（含未提交与未跟踪文件）做本地预检，使用 `no-changelog` 豁免时用 `CHANGELOG_PR_LABELS=no-changelog pnpm check` 传入标签。**不得以只跑 `check:repo`、`check:docs` 等局部命令的结果宣称验收通过**。
- PR 正文按模板描述范围、实测结果和未验项。 [PR 模板](../../../.github/PULL_REQUEST_TEMPLATE.md)
- 正文单独一行关联本仓库已有 Issue：完整解决使用 `Closes #编号`，部分完成使用 `Part of #编号`。若尚无对应 Issue 确需补建，必须先按 [创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr) 核查当前已有 Issue 与 PR，确认无同源 Issue 或在途 PR 后再新建。创建或更新 PR 后必须运行 `pnpm pr:check`，确认 changelog 预检通过、PR head 与本地 HEAD 一致且正文 Issue 引用有效；失败时先修正再宣称就绪。
- 提交前核对全量验证结果，推送前对待推送提交单独验签。 [验证流程](../../../AGENTS.md#71-阶梯式验证流程)
- 涉及聊天工具、随包 `SKILL.md` frontmatter 或 `config/resident-context-*.json` 时，推送前运行 `pnpm run check:context` 核对 `Baseline vs PR Delta` 与预算余量；`config/resident-context-*.json` 受 `.github/CODEOWNERS` 保护，且 PR CI 会拉取 `origin/main` 基线对比，禁止篡改本分支 `baseline.json` 绕过门禁。
- 出现 `parent-tree does not match`、缺签或确需更新 PR 基线时，核对分支归属与并发修改，按本地重放、钩子重签、复验与 `--force-with-lease` 的既有流程处理。 [PR 分支重签 SOP](../../../scripts/sensitive-scan/README.md#updating-a-pull-request-branch)

## 检查与审查

- 用 `gh pr checks <PR号> --required` 结合当前 PR head、目标基线和对应运行确认门禁。 [GitHub Actions 核对](../../../CONTRIBUTING.md#71-github-actions)
- 定位失败作业或验签，核对分流与有条件跳过的原因；修正原因或在确认暂态故障恢复后再重试。
- 就绪核查或原因分析以只读证据和恢复步骤交付。
- 创建草稿或更新任务分支后重查当前 PR head 和必要检查。更新待审 PR 前核对是否会触发洛神或其他外部评审。
- 用当前差异和可复跑证据核对审查意见。评论、回复、resolve 及外部评审触发按 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界) 执行。
- 评审发现与发 RC（P0–P3 严重度、按改动面路由与输出契约）统一按 [review-forge-pr](../review-forge-pr/SKILL.md) 执行。
- 获准合并时检查确切待合入提交、必需检查、未解决讨论和批准状态。
