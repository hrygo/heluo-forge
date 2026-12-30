# 交付产物与判定工具字段规格（按需参考）

本文承接 `forge_devops_artifact_write` 与 `forge_gitee_delivery_gate` 下沉的详细字段规格；按需读取，不计入常驻上下文预算。

## 1. `forge_devops_artifact_write` 字段规格

产物落盘路径固定为 `<repoRoot>/.dsh-devops/<change>/<kind>.md`，写入定长六字段 front matter（`change`、`kind`、`generatedAt`、`sourceType`、`sourceRevision`、`commit`）。

### 1.1 `body` 与 `data` 互斥规则

| `kind` | 必填内容字段 | 禁止传入 | `meta` 额外必填项 |
|---|---|---|---|
| `context` | `body`（Markdown 正文，不含 front matter） | `data` | `sourceType`、`sourceRevision` |
| `clarify` | `data.findings`（非空/合法数组） | `body` | `sourceType`、`sourceRevision` |
| `plan` | `data.criteria` + `data.items` | `body` | `sourceType`、`sourceRevision` |
| `review` | `body` | `data` | `sourceType`、`sourceRevision`、`commit`、`model` |
| `report` | `body` | `data` | `sourceType`、`sourceRevision`、`evidence[]`（非空数组） |

### 1.2 `clarify` 的 `data.findings[]` 结构

每条 finding 必须满足全部机检条件，否则零落盘并返回 `ARTIFACT_CLARIFY_INVALID`、`problems[]` 与 `hint`：

```json
{
  "id": "Q-1",
  "kind": "acceptance",
  "question": "需要澄清的具体问题",
  "basis": "对应平台字段或文档依据（不可为空）",
  "options": [
    { "id": "O-1", "label": "方案一", "effect": "影响说明", "pros": ["优点"], "cons": ["缺点"] },
    { "id": "O-2", "label": "方案二", "effect": "影响说明", "pros": ["优点"], "cons": ["缺点"] }
  ],
  "recommendation": { "optionId": "O-2", "why": "推荐理由" }
}
```

- `kind` 取 `acceptance` 或 `scope` 时为硬门禁项；
- `options` 至少 2 项，`effect` 互异且每项 `pros`、`cons` 均非空；
- `recommendation.optionId` 必须命中 `options` 中某个 `id`。

### 1.3 `plan` 的 `data.criteria[]` 与 `data.items[]` 结构

机检不通过时零落盘并返回 `ARTIFACT_PLAN_INVALID`、`gaps[]` 与 `hint`：

```json
{
  "criteria": [
    { "index": 1, "text": "验收条件描述" }
  ],
  "items": [
    {
      "id": "P-1",
      "change": "具体实现改动",
      "criterionIndex": 1,
      "verification": [
        { "kind": "unit", "command": "node --test path/to/test.mjs" }
      ]
    }
  ]
}
```

- `criteria` 至少 1 条，`index` 从 1 开始；
- `items[].criterionIndex` 必须指向有效 `criteria` 条目；
- `verification` 至少 1 条，`kind` 取 `unit` / `integration` / `e2e` / `command` / `manual`，`command` 不可为空；
- 禁止在 `items` 中使用 `stage` / `stages` 固定阶段模板字段。

## 2. `forge_gitee_delivery_gate` 的 `criteria` 写法

`criteria` 包含四项：`acceptance`、`merged`、`pendingDelivery`、`humanConfirmed`（缺项一律按 `unknown` 处理，不计入通过）。每项支持简写字符串或结构化事实对象：

| 形式 | 适用项 | 合法示例 |
|---|---|---|
| 简写取值 | 全部四项 | `"pass"` / `"fail"` / `"unknown"`（`pendingDelivery` 为 `"pass"` 表示无未完成交付） |
| 通用事实对象 | `acceptance` / `merged` / 全部 | `{ "status": "passed", "evidence": "...", "sourceType": "local-execution" }`（`status` 取 `passed` / `failed` / `unknown`） |
| 计数对象 | `pendingDelivery` | `{ "count": 0 }` |
| 人工确认对象 | `humanConfirmed` | `{ "decision": "confirmed" }` |
