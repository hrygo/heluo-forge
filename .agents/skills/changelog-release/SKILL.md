---
name: changelog-release
description: 在发版切 tag 前聚合 changelog.d/ 全部碎片到 CHANGELOG.md，撰写面向用户的版本价值摘要并核验 Release Notes 提取结果；不用于日常功能或修复 PR。
---

# Heluo Forge 发版日志聚合与验收

## 前置条件

- 仅在发版分支（`release/<版本号>`、`chore/release`、`chore/release/*` 或 `chore/release-*`）或带 `release` 标签的发版 PR 中修改 [CHANGELOG.md](../../../CHANGELOG.md)。常规正式版与主干 alpha 测试版继续直接在 `main` 晋升；当使用并行的 `alpha` 分支发布 `vX.Y.Z-alpha*` 测试版时，在 `alpha` 上晋升并遵循 [alpha-release-branch](../alpha-release-branch/SKILL.md)。
- **正式 `vX.Y.Z` 红线**：拟切正式标签须先确认随包内置默认启用功能满足[纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)开箱即用与 UI 零困扰红线。

## 聚合与终检

1. 跑 `node --run check:changelog`，审阅 `changelog.d/` 全部碎片与 `## [Unreleased]`，排查重复、漏号或破坏性迁移说明。
2. 撰写**一段**面向用户的连续中文摘要（禁列表/引用/标题，≥ 12 可见字符），说明可感知价值、交互改进与风险消除。
3. 先 `--dry-run` 预览再晋升，并跑严格空碎片校验与提取校验（与 [release-bundle.yml](../../../.github/workflows/release-bundle.yml) 一致）：

```sh
node scripts/changelog.mjs release --tag vX.Y.Z --summary "<单段中文价值摘要>" --dry-run
node scripts/changelog.mjs release --tag vX.Y.Z --summary "<单段中文价值摘要>"
node scripts/changelog.mjs check --require-empty-fragments
node scripts/changelog.mjs extract --tag vX.Y.Z --strict --json
```

4. 确认 `git status --short` 中已消费碎片已删、`changelog.d/README.md` 未改、`## [Unreleased]` 已空。后续按 [CHANGELOG 联动](../../../CONTRIBUTING.md#41-changelog-与-release-notes-联动) 与 [统一构建技能](../heluo-forge-release-bundle/SKILL.md) 推进；在 GitHub Releases 点击 Publish 时**禁止点击 “Generate release notes” 覆盖 Draft 正文**。
