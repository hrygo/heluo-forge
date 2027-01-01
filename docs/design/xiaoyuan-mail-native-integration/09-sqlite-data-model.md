# 模块 9：全阶段统一 SQLite 数据架构与增量演进规划

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040I |
| 文档名称 | 模块 9：全阶段统一 SQLite 数据架构与增量演进规划 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-01 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 贯通 Stage 1–4 的统一数据演进蓝图：当前 `@heluo/forge-plugin-mail` 实装 **`schema_version = 14`**（**33 张常规 `STRICT` 表** + `mail_message_fts` 及其 5 张影子表 + **26 条索引**）；Stage 1 基表基础以[模块 8 §6](08-v1-implementation-contract.md#6-sqlite-stage-1-核心-schemanodesqlite-全量-strict)为准。 |
| 模块状态 | 离线实现与单测通过（v1→v14 迁移已验证；企业实机待验） |

> **编制依据**：[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004`）、主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`），以及上游 Zy-Mail `v2.0.11`（`src/db/schema-v2.sql`，实测 48 张表）盘点。

## 1. 全阶段统一存储基线与安全红线

遵循 `CORP-DSH-ENG-004`，`@heluo/forge-plugin-mail` 全阶段仅维护**一套**统一演进的 SQLite 业务库，禁止在不同阶段另起平行表名或第二套主键体系：

1. **独立业务库，严禁混入凭据库**：业务库存放于平台用户数据目录且在 Git 工作区与安装目录之外；严禁写入 `@heluo/forge-core-credentials-keychain` 凭据库，严禁保存邮箱密码、Cookie、SID 或令牌。
2. **统一命名与约束规范**：
   - 账号隔离列全库统一为 `account_id`（关联 `account_binding(account_id)`）；除按设计保留、不设账号外键的零正文审计表 `mail_audit_event` 外，所有业务子表采用复合 `(account_id, ...)` 外键并在查询中强制携带 `WHERE account_id = ?`。
   - 垃圾状态列全库统一为 `spam_state`（`'clean' | 'spam' | 'unknown'`），彻底取消旧的 `is_spam` 布尔列。
   - 全部常规业务表声明 `STRICT`，所有 JSON 列强制 `CHECK(json_valid(...) = 1)`，所有时间戳统一采用固定宽度 ISO-8601 UTC `TEXT`（`YYYY-MM-DDTHH:MM:SS.sssZ`）。
   - 所有连接由 Host 唯一创建并显式执行：`PRAGMA journal_mode = WAL;`、`PRAGMA foreign_keys = ON;`、`PRAGMA busy_timeout = 5000;`、`PRAGMA synchronous = NORMAL;`。
3. **软解绑与逆拓扑清理**：全库外键统一采用 `ON DELETE RESTRICT`（杜绝 `CASCADE` 与 `RESTRICT` 混用导致的删除死锁）。日常解绑执行软解绑（`account_binding.active = 0`）；仅用户显式选择彻底清理该账号本地数据时，由 Host 在单事务内按逆拓扑顺序删除子表记录。
4. **顺序迁移与防降级**：`mail_meta` 记录当前 `schema_version`；低于当前代码版本执行前向幂等迁移，高于当前版本直接拒绝启动。

## 2. 从 Zy-Mail 既有表的收敛与分阶段映射

上游 Zy-Mail `v2.0.11` `src/db/schema-v2.sql` 实测包含 **48 张表**（叠加 `auxiliary-tables.js`、`index.js` 与 `migrations/` 运行时辅助/迁移表共 **54 张表**）。本仓库当前实装 **`schema_version = 14`**，共 **33 张常规 `STRICT` 表** + `mail_message_fts`（含 5 张影子表）+ **26 条二级索引**：

- 全量 33 张常规 `STRICT` 表名（与 `migrations.mjs` 及 `sqlite_master` 实测一致）：`mail_meta`、`account_binding`、`mail_settings`、`mail_folder`、`mail_message`、`mail_draft`、`mail_draft_revision`、`mail_protected_policy`、`mail_dlp_eval`、`mail_send_confirmation`、`mail_send_job`、`mail_send_attempt`、`mail_sent_evidence`、`mail_oab_contact`、`mail_contact_binding`、`mail_audit_event`、`mail_triage`、`mail_todo`、`mail_knowledge_card`、`mail_priority_rule`、`mail_priority_history_receipt`、`mail_daily_report`、`mail_daily_report_email`、`mail_commitment`、`mail_commitment_receipt`、`mail_template`、`mail_draft_attachment`、`mail_attachment_cache`、`mail_knowledge_revision`、`mail_daily_schedule`、`mail_workspace_binding`、`mail_message_session`、`mail_recall_request`。（注：不设 `mail_sync_failure`、`mail_attachment`、`mail_recall_confirmation` 表。）

| 处置类别 | 上游 Zy-Mail 典型表 | 原生重构处置 |
| --- | --- | --- |
| **Stage 1 核心基表（16 张）** | `emails`、`mail_drafts`、`mail_draft_revisions`、`mail_delivery_attempts`、`contact_bindings`、`oab_contacts` | 统一重构为模块 8 §6 的 `mail_meta`、`account_binding`、`mail_settings`、`mail_folder`、`mail_message`、`mail_draft`、`mail_draft_revision`、`mail_protected_policy`、`mail_dlp_eval`、`mail_send_confirmation`、`mail_send_job`、`mail_send_attempt`、`mail_sent_evidence`、`mail_oab_contact`、`mail_contact_binding`、`mail_audit_event` 16 张 `STRICT` 表 |
| **Stage 2–4 实装增量表（17 张）** | `action_items`、`knowledge_*`、`priority_rule*`、`attachments`、`mail_recall_approval_requests`、晨报表、工作区与会话映射 | 增量新增 `mail_triage`、`mail_todo`、`mail_knowledge_card`、`mail_knowledge_revision`、`mail_priority_rule`、`mail_priority_history_receipt`、`mail_daily_report`、`mail_daily_report_email`、`mail_daily_schedule`、`mail_commitment`、`mail_commitment_receipt`、`mail_template`、`mail_draft_attachment`、`mail_attachment_cache`、`mail_workspace_binding`、`mail_message_session`、`mail_recall_request`（另配可选 `FTS5` 虚表 `mail_message_fts`） |
| **彻底摒弃** | `workspace_migration_*`、`workspace_shadow_*`、`workspace_projection_*`、`*_next`、`pipeline_*`、`spam_stats`/`spam_tokens`、Obsidian/飞书同步字段 | 不继承旧双态迁移、影子重放、本地 Bayes 垃圾统计与外部通道历史债务 |

## 3. Stage 1 核心基表（引用模块 8，不重复定义）

Stage 1（`schema_version = 1`，Stage 1.x 经前向迁移 `schema_version = 2` 在 `mail_message` 追加 `has_attachment` 与 `attachments_json` 两列只读附件元数据，维持 16 张 `STRICT` 基表与 9 条索引）的完整 DDL 与索引唯一定义在[模块 8 §6](08-v1-implementation-contract.md#6-sqlite-stage-1-核心-schemanodesqlite-全量-strict)，并已为后续阶段预留以下演进锚点：

- `mail_folder`：`unread_count`、`sync_cursor`（支撑 Stage 3 增量同步与未读聚合）。
- `mail_message`：`ingest_seq`（单调递增入库序号，支撑 Stage 2 晨报增量游标）、`thread_id`（支撑 Stage 2/3 线索聚合）、`is_read`（支撑 Stage 3 已读态与分诊投影）。
- `mail_audit_event`：全阶段共用唯一零正文审计表。

## 4. Stage 2 增量表（每日晨报，引用模块 10）

Stage 2（`schema_version = 3`）在 Stage 1.x 基表上纯增量追加 3 张 `STRICT` 表（完整 DDL 见[模块 10 §5.2](10-native-daily-briefing.md#52-sqlite-stage-2-增量表strict追加至统一业务库)）：

- `mail_daily_report`：按 `(account_id, report_date, batch_seq)` 唯一约束，记录 `cursor_start_seq`/`cursor_end_seq`（关联 `mail_message.ingest_seq`）。
- `mail_daily_report_email`：复合外键关联 `mail_daily_report` 与 `mail_message(account_id, message_id)`，支撑读信页内嵌研判卡。
- `mail_daily_schedule`：主键 `account_id`，列为 `schedule_id`、`title`、`prompt`、`created_at`、`updated_at`（仅记录本账号在 DSH 原生调度器中的晨报绑定 ID，不复制宿主调度字段）。

## 5. Stage 3–4 关键实装增量表（与 `migrations.mjs` v14 对齐）

以下表结构均以 `packages/forge-plugin-mail/src/store/migrations.mjs` 为单一真源（不设虚构表 `mail_sync_failure` / `mail_attachment` / `mail_recall_confirmation` 及虚构列 `manual_override`）：

- **`mail_triage`**：使用 `priority_source`（`'manual' | 'user_manual' | ...`）保护人工判级（无 `manual_override` 或 `version` 列）。
- **`mail_todo`**：含 `substeps_json`（v11 追加）与 `version` 乐观锁。
- **`mail_knowledge_card` / `mail_knowledge_revision`**：含 `version` 乐观锁与修订快照（v10）。
- **`mail_priority_rule` / `mail_priority_history_receipt`**：确定性规则及历史重算回执（无虚构 `revision` 乐观锁列）。
- **`mail_commitment` / `mail_commitment_receipt`**：外发承诺追踪与回执表。
- **`mail_draft_attachment`**：`content_blob BLOB`、`byte_size <= 26214400`（`25 MiB`）、`sha256 GLOB 'sha256:*'`，索引 `idx_mail_draft_att_acct_draft`。
- **`mail_attachment_cache`**：状态 `pending | downloading | ready | failed`，支持 `DEFAULT_ACCOUNT_QUOTA_BYTES = 0`（默认不限总配额、不执行 LRU 淘汰；显式正数配置时启用 LRU）与本机可用磁盘 `< 2 GB` 暂停后台 `low` 队列。
- **`mail_message_fts`**：可选 `FTS5` `trigram` 虚表（仅索引 `spam_state = 'clean'`）。

## 6. v5–v14 增量迁移一览（当前 `schema_version = 14`）

`schema_version = 14`（33 张常规 `STRICT` 表 + `FTS5` 虚表及 5 张影子表 + 26 条索引）通过前向幂等迁移 `v1 → v2 → … → v14` 演进：

- **`v5`**：新增 `mail_recall_request` 与 `mail_template`（表结构见下方 DDL）。
- **`v6`**：按 `PRAGMA table_info` 幂等追加 `mail_folder.{total_count,depth,sort_order}` 与 `mail_settings.trusted_image_senders_json`。
- **`v7`**：追加 `mail_draft.html_body`；新增 `mail_draft_attachment`（`byte_size <= 26214400`、`25 MiB`）。
- **`v8`**：追加 `mail_settings.auto_download_max_bytes`；新增 `mail_attachment_cache` 与索引 `idx_mail_att_cache_acct_status`、`idx_mail_att_cache_acct_lru`（总配额默认 `0` 不限，显式正数才启用 LRU）。
- **`v9`**：追加 `mail_message.remote_deleted_at` 与部分索引 `idx_mail_message_unhydrated`。
- **`v10`**：新增 `mail_knowledge_revision` 并回填存量快照。
- **`v11`**：追加 `mail_todo.substeps_json`。
- **`v12`**：新增 `mail_daily_schedule`（`account_id`、`schedule_id`、`title`、`prompt`、`created_at`、`updated_at`）。
- **`v13`**：新增 `mail_workspace_binding`、`mail_message_session`（及 2 条索引）并追加 `mail_settings.embedded_chat_enabled`。
- **`v14`（当前实装）**：重建 `mail_recall_request` 扩宽 `state` `CHECK` 约束纳入 `'submitting'` 中间态，防止在网撤回期间并发取消或崩溃后重复尝试。

```sql
CREATE TABLE mail_recall_request (
  recall_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL,
  server_mid TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending_approval', 'submitting', 'cancelled', 'recalled', 'failed_known', 'recall_unverified')),
  recipients_result_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recipients_result_json) = 1),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, recall_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;
```

## 7. 并发、事务与逆拓扑数据清理

- **短事务边界**：所有写入使用 `BEGIN IMMEDIATE ... COMMIT` 包裹，严禁在事务内等待网络、模型或用户交互。
- **乐观锁冲突（`409`）**：`mail_draft.revision`、`mail_triage.version`、`mail_todo.version`、`mail_knowledge_card.version`、`mail_priority_rule.revision`、`mail_template.version` 更新必须带 `WHERE ... AND version/revision = ?`。
- **逆拓扑清理序（用户显式清除账号数据时）**：以 `ACCOUNT_PURGE_ORDER` 为唯一真源，按子表到父表逆序删除：`mail_message_session` → `mail_workspace_binding` → `mail_recall_request` / `mail_template` → `mail_commitment_receipt` / `mail_commitment` → `mail_daily_report_email` / `mail_daily_report` / `mail_daily_schedule` → `mail_triage` / `mail_todo` / `mail_knowledge_revision` / `mail_knowledge_card` / `mail_priority_rule` / `mail_priority_history_receipt` → Stage 1 子表 → `account_binding`（审计表 `mail_audit_event` 独立保留）；并在事务提交后经清理钩子删除对应 `<profileDir>/mail-attachments/acc_<accountHash>/` 磁盘目录。

## 8. 验收矩阵与待确认表

| 门禁 ID | 阶段 | 可判定断言 |
| --- | --- | --- |
| `M9-01` | Stage 1–4 | 全表 `STRICT` 与 `json_valid` 约束生效；前向迁移 `v1 → v2 → … → v14` 幂等且高版本库拒绝启动 |
| `M9-02` | Stage 1–4 | 跨 `account_id` 复合外键阻断与查询零串号；软解绑与逆拓扑清理无外键死锁 |
| `M9-03` | Stage 3 | `spam_state IN ('spam', 'unknown')` 邮件写入后 `mail_message_fts` 命中为 `0`；状态变为非 `clean` 时同事务清理索引 |
| `M9-04` | Stage 3–4 | 乐观锁旧 `version`/`revision` 返回 `409`；`mail_audit_event` 全链路零正文、零主题、零凭据 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040I-Q1` | 目标 `.dsh-version` 内嵌 Node/Electron 运行时对 `node:sqlite` `DatabaseSync` 与 `FTS5` 扩展的实机可用性核验 | DSH 平台组 | Stage 1 M1 建包前 / Stage 3 立项前 |
| `040I-Q2` | 本地邮件正文与附件缓存配额策略 | **已确认（本机优先）**：默认不限总缓存配额（`quotaBytes = 0`，默认不执行 LRU 淘汰；显式配置正数时启用 LRU），后台 `low` 自动缓存队列上限 `256` 并在可用磁盘 `< 2 GB` 时自动暂停（手动点击仍可按需下载） | 已闭合 |
