# `forge_workbench_storygen_sync` 动作与参数契约（L3 按需参考）

本参考文档供 `dop-story-split` 技能按需查阅，覆盖用户故事拆分 4 步工作区同步工具的全部动作与载荷约定。

## 1. 常用动作速查

| `action` | 必填参数 | 常用可选参数 | 说明 |
|---|---|---|---|
| `get_session` | `sessionId` | — | 读取最新拆分配置、未关联条目与右侧编辑后的故事列表 |
| `update_progress` | `sessionId`, `phase` | `stepLabel`, `percent`, `activeStoryKey` | 仅在进入大阶段或读取资料前更新状态 |
| `append_skeletons` | `sessionId`, `stories[]` | `replace`（首批 `true`）, `done`（末批 `true`）, `overlaps[]` | STEP 2 分批同步故事摘要（≤3 条/批） |
| `upsert_skeleton` | `sessionId`, `storyKey` | `summary`, `scopeBrief`, `descAsA`, `descIWant`, `descSoThat` | 单条摘要修订 |
| `upsert_story_ac` | `sessionId`, `storyKey`, `acText` | `descAsA`, `descIWant`, `descSoThat`, `accountingRule`, `done` | STEP 3 逐条推送三段式 AC（自动推进进度） |
| `propose_revision` | `sessionId`, `storyKey`, `targetStage` | `summary`, `scopeBrief`, `acText`, `notes` | 推送候选修订至对比框（`skeleton` 禁写 AC，`ac_detail` 改 AC） |
| `record_egm_review` | `sessionId`, `stage`, `summary` | `findingsCount` | 记录金鱼盲审结论摘要 |
| `export_snapshot` | `sessionId` | `stage` (`skeleton`/`ac_detail`) | 导出单份 Markdown 快照供金鱼盲审 |

## 2. 三段式混合标准 AC 规范

- `acText`（必填，≥11 字，建议 250–650 字，上限 10000 字）：
  - `【主流程场景】`：1–3 条核心场景，`编号、场景名：前置「...」；当「...」时；系统「可观测结果」`；
  - `【规则与边界】`：1–3 条数据口径、幂等/去重键、默认+可配置策略及明确不做范围；
  - `【异常与权限】`：1–2 条失败重试/降级、越界拦截与无权限拒绝行为。
- 严禁包含临时键（`st-1`/`st-2`）或未决占位词（`【待确认】`/`待业务确认`/`TBD`）。
- `accountingRule`：仅财务记账/科目分录类故事填写，普通故事必须传 `""`。
