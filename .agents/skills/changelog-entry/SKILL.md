---
name: changelog-entry
description: 在日常 PR 中记录面向用户或运维可见的变更，向 changelog.d/ 写入单 PR 变更碎片并自检；禁止直接编辑 CHANGELOG.md，不用于切版打 tag 或撰写整版摘要。
---

# Heluo Forge 变更碎片编写

- 日常 PR **严禁修改 [CHANGELOG.md](../../../CHANGELOG.md) 或 `changelog.d/README.md`**。
- **默认写碎片**：终端用户、管理员或交付运维可感知的新增、变更、弃用、移除、修复或安全加固。
- **受控豁免（`no-changelog` 标签）**：纯单测、纯内部重构、纯文档排版、CI 内部微调等无外部可感知影响改动（`dependabot[bot]` 自动豁免）。

## 生成与自检

用确定性脚本生成碎片（分支名含编号时可省 `--id`），写作正反例见[条目编写正反例](references/style-examples.md)；破坏性变更须写清迁移步骤与默认行为变化：

```sh
node scripts/changelog.mjs add \
  --id <issue或pr编号> \
  --slug <简短英文kebab-case> \
  --type <added|changed|deprecated|removed|fixed|security> \
  --text "<面向用户的中文变更说明（#编号）。>"
```

迭代期单步预检可跑 `node --run check:changelog` 与 `pnpm check:pr`（仅检查本地工作树碎片）；提交前仍须按 [AGENTS.md §0](../../../AGENTS.md#0-工具链与门禁) 跑全量 `pnpm check`（`no-changelog` 豁免时用 `CHANGELOG_PR_LABELS=no-changelog pnpm check`）；创建 PR 后跑 `pnpm pr:check`（远端 PR 模板与状态就绪检查）。
