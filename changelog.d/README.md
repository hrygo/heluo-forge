# Changelog 碎片目录

本目录存放待发版的单 PR 变更碎片文件，避免多个并发 PR 同时编辑根目录 [CHANGELOG.md](../CHANGELOG.md) 引发合并冲突。

## 规则

- **日常 PR 禁止直接修改 `CHANGELOG.md`**；用户或运维可见的变更应在本目录新增一个独立文件。
- 文件命名格式：`<issue或pr编号>-<短slug>.<分类>.md`（或 `<编号>.<分类>.md`），全小写 kebab-case。
- `<分类>` 严格限定为：`added`、`changed`、`deprecated`、`removed`、`fixed`、`security`。
- 推荐使用确定性命令创建：

```sh
pnpm changelog:add -- --id 1008 --slug network-zone-probe --type fixed --text "修复开发网/办公网区域探测将 302 等任意 HTTP 响应误判为可达的问题（#1008）。"
```

- 发版时运行 `pnpm changelog:release -- --tag vX.Y.Z --summary "<面向用户的版本价值摘要>"`，脚本会自动聚合本目录全部碎片写入 `CHANGELOG.md` 并删除已消费的碎片文件。
