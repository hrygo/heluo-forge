---
name: changelog-entry
description: 在日常 PR 中记录面向用户或运维可见的变更，向 changelog.d/ 写入单 PR 变更碎片并自检；禁止直接编辑 CHANGELOG.md，不用于切版打 tag 或撰写整版摘要。
---

# Heluo Forge 变更碎片编写

## 红线

- 日常 PR **严禁直接修改根目录 [CHANGELOG.md](../../../CHANGELOG.md)**；CI 会拦截非发版 PR 对 `CHANGELOG.md` 的改动。
- 每个 PR 只新增自己的独立碎片文件，避免多并发 PR 合并冲突。

## 1. 判断是否需要写碎片

- **需要写**：面向终端用户、管理员或交付运维可感知的新增能力、行为变更、配置/命令调整、弃用移除、缺陷修复或安全加固。
- **跳过不写**：纯单元测试补齐、纯内部代码重构、纯开发文档排版、CI 内部微调等无外部可感知影响的改动。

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
2. 运行 `git status --short` 或 `git diff --name-only origin/main`，确认**未修改 `CHANGELOG.md`**。
