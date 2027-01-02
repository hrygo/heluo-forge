---
name: alpha-release-branch
description: 管理 Heluo Forge 受保护的 alpha 预发布分支：执行 main 向 alpha 的单向 merge-down 同步、核查 vX.Y.Z-alpha* 测试版发版祖先门禁、把成熟特性从 alpha 干净回流 main 并排查常见拦截。不用于正式版 vX.Y.Z 发版、制包草稿终检或普通功能开发。
---

# Alpha 预发布分支管理与发版

`alpha` 分支是新增的一条并行 alpha 发版路线，**不要求所有 alpha 测试版都必须基于 `alpha` 分支发布**；日常仍可直接基于 `main` 发布 `vX.Y.Z-alpha*`，仅当存在暂不合入 `main` 的实验或灰度改动需要构建测试包时使用本分支。

## 定位与分支分工

| 分支 | 定位与允许标签 | 保护与合并规则 | `CHANGELOG.md` 分工 |
| --- | --- | --- | --- |
| `main` | 稳定主干；可发布正式版 `vX.Y.Z`、非 alpha 预发布标签及 `vX.Y.Z-alpha*` | 分支保护：强制线性历史、5 项必需 CI、1 approve + CODEOWNERS、`enforce_admins`、禁强推/禁删 | 常规晋升主干版本（含正式版 `vX.Y.Z` 与主干 alpha 测试版） |
| `alpha` | 新增的并行受保护预发布通道（不取代 `main` 直接发 alpha）；仅允许发布 `vX.Y.Z-alpha*` | Repository Ruleset `alpha-release-branch`：5 项必需 CI、禁强推、禁删、PR 线程解决、0 approve、允许 `merge`/`squash`/`rebase`；仅 Repository Admin 具 bypass 用于 `main -> alpha` 同步 | 仅晋升基于 `alpha` 分支发布的 `vX.Y.Z-alpha*` |

## 红线与门禁

- **正式及非 alpha 标签严禁从 `alpha` 发布**：`vX.Y.Z`、`rc`、`beta` 等标签必须可达自受保护的 `main` 分支（由 [check-release-tag-ancestry.mjs](../../../scripts/check-release-tag-ancestry.mjs) 与 [release-bundle.yml](../../../.github/workflows/release-bundle.yml) 强制校验）。
- **`main` 必须是 `alpha` 的祖先**：发布不在 `main` 上的 `vX.Y.Z-alpha*` 标签时，`origin/alpha` 必须存在、`origin/main` 必须是 `origin/alpha` 的祖先，且标签提交必须可达自 `origin/alpha`。
- **严禁对 `alpha` 执行 rebase 强推**：改写 `alpha` 历史会使既有 `vX.Y.Z-alpha-*` tag 脱离 `alpha`，导致后续提高 `private_build` 重跑旧 tag 被门禁永久拒绝。
- **严禁将 `alpha` 整支直接合并回 `main`**：避免 alpha 专用配置、未成熟实验改动与测试版 CHANGELOG 晋升污染主干。
- **以 `main` 为合并目标严格锁定主干基线**：所有目标为 `main` 的分支（含日常开发与 `alpha` 特性回流）必须锁定 `main` 当前的 [.dsh-version](../../../.dsh-version) 与配套运行时锁台账（`services/forge-desktop/runtime-lock.json`、`primary-runtime-lock.json`、`pnpm-lock.yaml`），严禁夹带 `alpha` 实验 DSH 基线改动，回流与合入前须在 `main` 锁定的 DSH 版本下跑通门禁与探针。

## 标准作业流程

### 1. `main -> alpha` 单向 Merge-Down 同步

在 `main` 合入新提交且准备向 `alpha` 同步或发布测试版前执行；管理员仅借 Ruleset bypass 推送纯同步 merge commit：

```sh
git fetch origin main alpha
git merge-base --is-ancestor origin/main origin/alpha && echo "already synced" || echo "sync required"
```

需要同步时，在仓库根 `.worktrees/sync-main-to-alpha` 隔离工作树执行：

```sh
git worktree add --detach .worktrees/sync-main-to-alpha origin/alpha
cd .worktrees/sync-main-to-alpha
git merge --no-ff origin/main -m "chore(alpha): 同步 main 至 alpha（merge-down）"
git merge-base --is-ancestor origin/main HEAD
git push origin HEAD:alpha
```

- 遇冲突时人工解决并跑通受影响检查与 `node --run check:static` 后再推送。
- 若 `CHANGELOG.md` 因双分支晋升冲突，保留各自已发布版本章节，避免丢弃历史条目；确保 `node scripts/changelog.mjs check` 通过。
- 推送完成后回读 `git ls-remote origin refs/heads/alpha` 并执行 `git worktree remove .worktrees/sync-main-to-alpha` 清理临时工作树。

### 2. 向 `alpha` 合入实验 PR 与发布 `vX.Y.Z-alpha*` 测试版

1. 基于最新 `origin/alpha` 开特性分支，提交经本地 hooks 验签并提 PR 至 `alpha`（`check.yml` 与 `sensitive-attestation.yml` 均按 PR 目标分支 `alpha` 校验）；5 项必需 CI 全绿后即可合入（无需人工 approve）。
2. 执行流程 1 将最新 `origin/main` 同步进 `alpha`。
3. 按 [heluo-forge-release-bundle](../heluo-forge-release-bundle/SKILL.md#切版前聚合-changelogmd) 聚合测试版碎片并晋升 `vX.Y.Z-alpha*`。
4. 打 tag 前在目标提交执行本地门禁预检：

```sh
node scripts/check-release-tag-ancestry.mjs --ref-type tag --ref-name vX.Y.Z-alpha-N --head HEAD
```

5. 获明确发版授权后打附注 tag 并推送完整 refspec；后续构建核对、草稿终检与失败恢复转交 [heluo-forge-release-bundle](../heluo-forge-release-bundle/SKILL.md)。

### 3. 成熟特性从 `alpha` 干净回流 `main`

1. 基于最新 `origin/main` 新建功能分支（不得直接把 `alpha` 提向 `main`）。
2. 使用 `git cherry-pick` 或重放仅挑选成熟功能提交，排除 alpha 专用配置、实验 DSH 基线升级与测试版 `CHANGELOG.md` 晋升，确认 [.dsh-version](../../../.dsh-version) 与运行时锁台账严格保持在 `main` 基线。
3. 在新分支跑通验签（`node scripts/sensitive-scan/verify.mjs --base origin/main --head HEAD`）、`pnpm check` 以及锁定 `main` `.dsh-version` 的宿主探针演练，提 PR 至 `main` 经完整评审（1 approve + CODEOWNERS）合入。
4. 合入 `main` 后再执行一次流程 1（`main -> alpha` merge-down）收敛历史。

## 故障排查速查

| 现象 | 根因 | 恢复动作 |
| --- | --- | --- |
| `MAIN_NOT_ANCESTOR_OF_ALPHA` | `main` 已有新提交尚未同步至 `alpha`，或 `alpha` 分叉缺失 `main` | 执行流程 1 做 `git merge --no-ff origin/main` 推入 `alpha` 后重跑预检或触发重建 |
| `TAG_NOT_ON_MAIN` | 非 alpha 标签（如 `vX.Y.Z`、`rc`、`beta`）指向仅存在于 `alpha` 的提交 | 按流程 3 将特性干净回流 `main`，在 `main` 上重新切正式或 rc 标签 |
| 对 `main -> alpha` 建 PR 后 `sensitive-attestation-verify` 失败 | `main` 上的 squash 提交无本地 `Sensitive-Scan` trailer，且该门禁不接受 `--allow-server-merge` | 关闭该 PR，改用流程 1 由管理员经 Ruleset bypass 直接推送 `merge --no-ff` 同步提交 |
