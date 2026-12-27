---
name: changelog-entry
description: 在日常 PR 中记录面向用户或运维可见的变更，向 changelog.d/ 写入单 PR 变更碎片并自检；禁止直接编辑 CHANGELOG.md，不用于切版打 tag 或撰写整版摘要。
---

# Heluo Forge 变更碎片编写

## 红线

- 日常 PR **严禁直接修改根目录 [CHANGELOG.md](../../../CHANGELOG.md)**，且**无需修改 `changelog.d/README.md`**（避免制造新的共享文件冲突点）。
- **所有非发版 PR 默认必须新增或修改至少一个 `changelog.d/` 碎片文件**；本地 `pnpm check:static` 与 `pnpm check` 会执行同一策略预检，CI 在 `check.yml` 首个阶段再次拦截并输出可直接复制的修复命令。

## 1. 判断写碎片还是走受控豁免

- **默认写碎片**：面向终端用户、管理员或交付运维可感知的新增能力、行为变更、配置/命令调整、弃用移除、缺陷修复或安全加固。
- **受控豁免（`no-changelog` 标签）**：纯单元测试补齐、纯内部代码重构、纯文档排版、CI 内部微调等无外部可感知影响的改动，不写碎片并在 PR 页面添加 `no-changelog` 标签放行（`dependabot[bot]` 依赖升级 PR 自动豁免）。

## 2. 用确定性脚本生成碎片

直接运行脚本生成规范文件名与条目，避免手拼文件名或分类出错（若当前分支名已含编号，如 `feat/1009-xxx`，可省略 `--id`）：

```sh
node scripts/changelog.mjs add \
  --id <issue或pr编号> \
  --slug <简短英文kebab-case> \
  --type <added|changed|deprecated|removed|fixed|security> \
  --text "<面向用户的中文变更说明（#编号）。>"
```

- 分类映射：`added`（新增）、`changed`（变更）、`deprecated`（弃用）、`removed`（移除）、`fixed`（修复）、`security`（安全）。
- 写作口径与正反例见 [条目编写正反例](references/style-examples.md)。破坏性变更或配置迁移须在条目中写清迁移步骤与默认行为变化。
- 禁止在碎片正文内写 `#` 标题或合并冲突标记。

## 3. 自检闭环

提交前必须全部通过：

1. 运行 `node --run check:changelog`，确认新碎片通过命名、分类与正文校验。
2. 运行 `git status --short` 或 `git diff --name-only origin/main`，确认**未修改 `CHANGELOG.md` 与 `changelog.d/README.md`**。
3. 运行 `pnpm check:pr`（`pnpm check` 与本地 `pnpm check:static` 已包含）按 `origin/main` 的 merge-base 与当前工作区（含未提交与未跟踪文件）的差异预检；无差异时自动跳过。只跑 `check:repo` 或 `check:docs` 不代表通过本项。PR 拥有 `no-changelog` 标签时，本地用 `CHANGELOG_PR_LABELS=no-changelog pnpm check` 复现同一豁免；创建 PR 后再运行 `pnpm pr:check` 校验正文 Issue 引用与 PR head。
