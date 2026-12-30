# `forge_workbench_docgen_sync` 动作与参数契约（L3 按需参考）

本参考文档供 `dop-req-docgen` 技能按需查阅，覆盖工作区 4 步同步工具的全部动作与载荷约定。

## 1. 常用动作速查

| `action` | 必填参数 | 常用可选参数 | 说明 |
|---|---|---|---|
| `init_session` | `docTitle` | `templateId`, `themeSummary`, `phase` | 初始化工作区会话 |
| `get_session` | `sessionId` | `scope` (`analysis`/`outline`/`chapter`), `sectionId`, `chapterId` | 读取用户在右侧修改后的最新内容 |
| `update_progress` | `sessionId`, `phase` | `stepLabel`, `percent`, `clarification`, `egmReview` | 大阶段切换或资料检索前更新进度 |
| `upsert_analysis_section` | `sessionId`, `sectionId`, `heading` | `paragraphs[]`, `tables[]`, `images[]`, `blocks[]`, `done` | STEP 2 逐节推送需求分析（1 节 1 调） |
| `append_outline_nodes` | `sessionId`, `outline[]` | `replace`（仅第 1 批传 `true`）, `done`（最后 1 批传 `true`） | STEP 3 分批推送大纲（≤6 节/批） |
| `upsert_chapter` | `sessionId`, `chapterId`, `heading` | `paragraphs[]`, `tables[]`, `images[]`, `blocks[]`, `diagrams[]`, `sourceRefs[]` | STEP 4 逐节推送实质初稿（自动刷进度） |
| `propose_revision` | `sessionId`, `scope`, `sectionId`/`chapterId` | `paragraphs[]`, `tables[]`, `instruction`, `mode` | 推送候选修订至右侧预览对比框（不覆盖原文） |
| `export_snapshot` | `sessionId` | `scope` (`outline`/`chapter`) | 导出受控 Markdown 快照供金鱼盲审 |

## 2. 结构化字段规范

- `tables`: `[{ caption?, headers: string[], rows: string[][] }]`；
- `images`: `[{ assetId: string, caption?: string }]`（工作台内存资产，直接透传，严禁在本地磁盘检索 `image.png`）；
- `blocks`: 可选有序图文表混排数组 `[{ type: "paragraph", text } | { type: "table", ... } | { type: "image", assetId, caption? }]`；
- `clarification`: `{ round: number, understood: string[], openQuestions: string[], assumptions: string[] }`。
