---
name: changelog-release
description: 在发版切 tag 前聚合 changelog.d/ 全部碎片到 CHANGELOG.md，撰写面向用户的版本价值摘要并核验 Release Notes 提取结果；不用于日常功能或修复 PR。
---

# Heluo Forge 发版日志聚合与验收

## 前置条件

- 仅在发版专用分支（`release/<版本号>` 或 `chore/release-*`）或带有 `release` 标签的发版 PR 中修改 [CHANGELOG.md](../../../CHANGELOG.md)。
- 确认当前分支已同步目标基线，且无未决的发版前合并项。
- **正式标签默认启用红线**：拟切正式 `vX.Y.Z` 标签时，须先核对随包内置默认启用功能满足[平台化拓展指导纲领 §3 第 3 条](../../../docs/architecture/platform-extensibility-charter.md#3-核心边界原则存量平稳增量严控与插件市场优先)的**开箱即用与 UI 零困扰**红线；不达标者严禁默认启用或写入正式版可用宣称。

## 1. 盘点待发版碎片

1. 运行 `node --run check:changelog`，确认 `changelog.d/` 内所有碎片与现有 `CHANGELOG.md` 均校验通过。
2. 审阅 `changelog.d/` 中的全部碎片（及 `## [Unreleased]` 残留条目，如有），核对有无重复条目、遗漏的 Issue/PR 编号或需特别强调的破坏性迁移说明。

## 2. 撰写版本价值摘要并执行晋升

基于全部待发版条目，撰写**一段**面向用户的连续中文摘要（不能是列表、引用或标题，不少于 12 个可见字符），清晰说明本版为用户带来了什么可感知能力、改善了哪些日常交互、消除了哪些运维或使用风险。

先用 `--dry-run` 预览，再正式执行晋升（自动聚合碎片、写入新版本章节、更新底部 Compare 链接并删除已消费碎片）：

```sh
node scripts/changelog.mjs release --tag vX.Y.Z --summary "<面向用户的单段中文价值摘要>" --dry-run
node scripts/changelog.mjs release --tag vX.Y.Z --summary "<面向用户的单段中文价值摘要>"
```

## 3. 终检闭环

1. 运行 `node scripts/changelog.mjs check --require-empty-fragments`，确认 `CHANGELOG.md` 校验通过且 `changelog.d/` **零残留未消费碎片**（与 `release-bundle.yml` 的 `release-preflight` 门禁一致）。
2. 运行与 [release-bundle.yml](../../../.github/workflows/release-bundle.yml) 一致的严格提取校验：

```sh
node scripts/changelog.mjs extract --tag vX.Y.Z --strict --json
```

3. 核对 `git status --short`：已消费的 `changelog.d/*.md` 碎片已删除，`changelog.d/README.md` 保留且未修改，`## [Unreleased]` 已清空。
4. 按 [CHANGELOG 与 Release Notes 联动](../../../CONTRIBUTING.md#41-changelog-与-release-notes-联动) 与 [统一构建技能](../heluo-forge-release-bundle/SKILL.md) 完成后续提交、正式标签开箱即用与 UI 零困扰核验、打 tag 与发版流程；最终在 GitHub Releases 页面点击 Publish 时，**禁止点击 “Generate release notes” 覆盖已绑定的 Draft 正文**。
