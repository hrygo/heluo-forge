---
name: prepare-forge-pr
description: 准备、提交或更新 Heluo Forge 同仓 PR：编写 changelog.d/ 用户可见变更碎片、执行本地全量门禁与提交验签、核对 Issue 关联与必需 CI 检查；不用于只读代码审查发 RC、需求设计或发版切 tag。
---

# Heluo Forge 变更碎片与 PR 交付

## 变更碎片（`changelog.d/`）

- 日常 PR **严禁修改 [CHANGELOG.md](../../../CHANGELOG.md) 或 `changelog.d/README.md`**。
- **默认写碎片**：终端用户、管理员或交付运维可感知的新增、变更、弃用、移除、修复或安全加固。用确定性脚本生成碎片（分支名含编号时可省 `--id`），正反例见[条目编写正反例](references/changelog-examples.md)；破坏性变更须写清迁移步骤与默认行为变化：
  ```sh
  node scripts/changelog.mjs add \
    --id <issue或pr编号> \
    --slug <简短英文kebab-case> \
    --type <added|changed|deprecated|removed|fixed|security> \
    --text "<面向用户的中文变更说明（#编号）。>"
  ```
- **受控豁免（`no-changelog` 标签）**：纯单测、纯内部重构、纯文档排版、CI 内部微调等无外部可感知影响改动（`dependabot[bot]` 自动豁免），本地校验传 `CHANGELOG_PR_LABELS=no-changelog pnpm check`。

## 提交、验签与 PR 就绪

- 核对任务分支、基线与差异，使提交、检查与验收记录对应同一变更；以 `main` 为合并目标时须确认 [.dsh-version](../../../.dsh-version) 与运行时台账锁定在 `main` 基线（本机全局 `dsh` 版本不一致时，用 `node scripts/ci/run-dsh-probe-suite.mjs --mode=rehearsal --cache=on` 或隔离前缀 `DSH_BIN` 按目标 `.dsh-version` 实测，严禁改全局 `dsh`）。迭代期可先跑 `node --run check:changelog` 与 `pnpm check:pr`，提交前按 [AGENTS.md §0](../../../AGENTS.md#0-工具链与门禁) 执行全量 `pnpm check`，推送前跑 `node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD` 确认验签通过。
- 涉聊天工具、随包 `SKILL.md` frontmatter 或 `config/resident-context-budget.json` / `config/resident-context.baseline.json` 时，推送前跑 `pnpm run check:context` 核对 `Baseline vs PR Delta`；两份配置受 `.github/CODEOWNERS` 保护，严禁篡改本分支 `config/resident-context.baseline.json` 绕过门禁。
- PR 正文按 [PR 模板](../../../.github/PULL_REQUEST_TEMPLATE.md) 填写范围、实测与未验项，并独立一行写 `Closes #编号` 或 `Part of #编号`。尚无 Issue 时先按[创建 Issue 前审查已有 Issue 与 PR](../plan-forge-change/SKILL.md#创建-issue-前审查已有-issue-与-pr)核查再建。创建或更新 PR 后跑 `pnpm pr:check`。
- 遇 `parent-tree does not match`、缺签或更新 PR 基线时，按本地重放、钩子重签、复验与 `--force-with-lease` 处理，**严禁在网页端更新基线**（[PR 分支重签 SOP](../../../scripts/sensitive-scan/README.md#updating-a-pull-request-branch)）。

## CI 与评审协同

- 用 `gh pr checks <PR号> --required` 核对确切 PR head 与目标基线（[GitHub Actions 核对](../../../CONTRIBUTING.md#71-github-actions)）；定位失败作业或有条件跳过原因后再重试。
- 更新待审 PR 前核对是否触发外部评审；评论、回复、resolve 及外部评审触发按 [仓库决策与授权](../../../AGENTS.md#23-决策授权与审批边界) 执行。
- 只读评审发现与发 RC 走 [review-forge-pr](../review-forge-pr/SKILL.md)。获准合并前核对确切待合入提交、必需检查、未解讨论与批准状态。
