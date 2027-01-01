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
| 门禁 | 贯通 Stage 1–4 的统一数据演进蓝图：当前 `@heluo/forge-plugin-mail` 实装 `schema_version = 13`（33 张 `STRICT` 表 + 26 条索引 + 可选 FTS5 trigram），Stage 1 基表唯一以[模块 8 §6](08-v1-implementation-contract.md#6-sqlite-stage-1-核心-schemanodesqlite-全量-strict)为准。 |
| 模块状态 | 离线实现与单测通过（v1→v13 迁移已验证；企业实机待验） |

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

上游 Zy-Mail `v2.0.11` `src/db/schema-v2.sql` 实测包含 **48 张表**（叠加 `auxiliary-tables.js`、`index.js` 与 `migrations/` 运行时辅助/迁移表共 **54 张表**）（含多代迁移、双态投影、外部通道与本地启发式表）。本规划将其收敛为**分阶段纯增量演进的 30 张表**（Stage 1 16 张基表 + Stage 2 3 张 + Stage 3 9 张含 1 张 FTS5 + Stage 4 2 张）：

| 处置类别 | 上游 Zy-Mail 典型表 | 原生重构处置 |
| --- | --- | --- |
| **Stage 1 核心基表（16 张）** | `emails`、`mail_drafts`、`mail_draft_revisions`、`mail_delivery_attempts`、`contact_bindings`、`oab_contacts` | 统一重构为模块 8 §6 的 `mail_message`、`mail_draft`、`mail_draft_revision`、`mail_send_confirmation`、`mail_send_job`、`mail_send_attempt`、`mail_sent_evidence`、`mail_oab_contact`（最小化字段）、`mail_contact_binding`、`mail_protected_policy`、`mail_dlp_eval`、`mail_settings`、`mail_audit_event` 等 16 张 `STRICT` 表 |
| **Stage 2–4 纯增量扩展（14 张）** | `action_items`、`knowledge_*`、`priority_rule*`、`attachments`、`mail_recall_approval_requests`、晨报表 | 在 Stage 1 基表之上按阶段通过前向迁移增量建表，直接引用 `(account_id, message_id)` 与 `(account_id, draft_id, revision)` |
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
- `mail_daily_schedule`：记录本账号在 DSH 原生调度器中的晨报定时配置与 `dsh_schedule_id`。

## 5. Stage 3 增量表（工作台、附件、FTS5 与确定性规则）

Stage 3（`schema_version = 4`）在 Stage 1.x 基表上纯增量追加 8 张 `STRICT` 业务表与 1 张 `FTS5` 虚拟表，全部复用 `account_id`、`(account_id, message_id)` 与 `spam_state = 'clean'` 隔离口径：

```sql
CREATE TABLE mail_sync_failure (
  failure_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  folder_id TEXT NOT NULL,
  server_mid TEXT,
  error_code TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count >= 0),
  next_retry_at TEXT,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE mail_attachment (
  attachment_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  sha256 TEXT,
  storage_rel_path TEXT,
  is_inline INTEGER NOT NULL DEFAULT 0 CHECK(is_inline IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(account_id, attachment_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_draft_attachment (
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  attachment_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0),
  sha256 TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('upload', 'mail_ref', 'dop_ref')),
  PRIMARY KEY(account_id, draft_id, revision, attachment_id),
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_triage (
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'P2' CHECK(priority IN ('P0', 'P1', 'P2')),
  manual_override INTEGER NOT NULL DEFAULT 0 CHECK(manual_override IN (0, 1)),
  handled INTEGER NOT NULL DEFAULT 0 CHECK(handled IN (0, 1)),
  archived_at TEXT,
  snoozed_until TEXT,
  rule_id TEXT,
  reason_code TEXT NOT NULL DEFAULT 'system_default',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

-- 仅索引 spam_state = 'clean' 的邮件元数据与摘要；由 Host 事务同步维护，FTS5 不可用时降级有界 instr 扫描
CREATE VIRTUAL TABLE mail_message_fts USING fts5(
  account_id UNINDEXED,
  message_id UNINDEXED,
  subject,
  from_name,
  from_addr,
  snippet
);

CREATE TABLE mail_todo (
  todo_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  source_message_id TEXT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'waiting', 'done')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('high', 'normal')),
  planned_for TEXT,
  due_at TEXT,
  snoozed_until TEXT,
  waiting_on TEXT,
  waiting_since TEXT,
  provenance TEXT NOT NULL DEFAULT 'human' CHECK(provenance IN ('human', 'ai_assisted')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(account_id, source_message_id)
    REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_knowledge_card (
  card_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) = 1),
  source_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_refs_json) = 1),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed', 'archived')),
  provenance TEXT NOT NULL DEFAULT 'human' CHECK(provenance IN ('human', 'ai_assisted')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE mail_priority_rule (
  rule_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  type TEXT NOT NULL CHECK(type IN ('sender', 'keyword')),
  pattern TEXT NOT NULL,
  match_mode TEXT NOT NULL CHECK(match_mode IN ('exact', 'contains')),
  target_level TEXT NOT NULL CHECK(target_level IN ('P0', 'P1', 'P2')),
  rule_mode TEXT NOT NULL CHECK(rule_mode IN ('fixed', 'watch')),
  source TEXT NOT NULL DEFAULT 'user' CHECK(source IN ('user', 'legacy')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision >= 1),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE mail_priority_history_receipt (
  preview_token TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  base_rules_revision INTEGER NOT NULL,
  scope_json TEXT NOT NULL CHECK(json_valid(scope_json) = 1),
  affected_count INTEGER NOT NULL CHECK(affected_count >= 0),
  skipped_manual INTEGER NOT NULL DEFAULT 0 CHECK(skipped_manual >= 0),
  skipped_non_clean INTEGER NOT NULL DEFAULT 0 CHECK(skipped_non_clean >= 0),
  applied_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_mail_triage_priority ON mail_triage(account_id, priority, archived_at, snoozed_until);
CREATE INDEX idx_mail_todo_status ON mail_todo(account_id, status, planned_for, due_at);
CREATE INDEX idx_mail_knowledge_status ON mail_knowledge_card(account_id, status, updated_at DESC);
CREATE INDEX idx_mail_rules_ordinal ON mail_priority_rule(account_id, enabled, ordinal ASC);
```

## 6. Stage 4 增量表（发后撤回确认与模板库）

Stage 4 增量迁移与当前实装 `@heluo/forge-plugin-mail` 统一库（`schema_version = 13`，共 33 张 `STRICT` 表 + 26 条索引 + 可选 `FTS5` trigram）通过前向幂等迁移 `v1 → v2 → v3 → v4 → v5 → v6 → v7 → v8 → v9 → v10 → v11 → v12 → v13` 演进：

- **`v5`**：新增发后撤回与模板库表（下文规划蓝图为 `mail_recall_confirmation` / `mail_template`，当前实装表名为 `mail_recall_request` / `mail_template`）。
- **`v6`（增量 4 列）**：不新增表，仅按 `PRAGMA table_info(...)` 幂等追加：
  - `mail_folder.total_count`：`INTEGER CHECK(total_count IS NULL OR total_count >= 0)`（服务端文件夹真实总封数，供头部展示与平滑分页）
  - `mail_folder.depth`：`INTEGER NOT NULL DEFAULT 0 CHECK(depth >= 0 AND depth <= 8)`（嵌套文件夹缩进层级）
  - `mail_folder.sort_order`：`INTEGER NOT NULL DEFAULT 0 CHECK(sort_order >= 0)`（服务端文件夹树顺序）
  - `mail_settings.trusted_image_senders_json`：`TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(trusted_image_senders_json) = 1)`（每账号外部图片信任发件人邮箱列表）
- **`v7`（富文本与草稿附件暂存）**：
  - 按 `PRAGMA table_info('mail_draft')` 幂等追加 `mail_draft.html_body TEXT`（存储经 `sanitizeComposeHtml` 净化的安全 HTML 正文）；
  - 新增 `mail_draft_attachment` `STRICT` 暂存表（`content_blob BLOB`、`byte_size <= 26214400`、`sha256 GLOB 'sha256:*'`，并建索引 `idx_mail_draft_att_acct_draft`）。投递 `sent` 成功、草稿 `softCancelDraft` 软取消或账号逆拓扑清理时均原子清除对应暂存行。
- **`v8`（本机受控附件缓存与自动缓存阈值）**：
  - 按 `PRAGMA table_info('mail_settings')` 幂等追加 `mail_settings.auto_download_max_bytes`：`INTEGER NOT NULL DEFAULT 52428800 CHECK(auto_download_max_bytes >= 0 AND auto_download_max_bytes <= 2147483648)`（默认 `50 MB`，`0` 表示仅点击按需下载）；
  - 新增 `mail_attachment_cache` `STRICT` 元数据表（复合外键引用 `(account_id, message_id)`，状态枚举 `pending | downloading | ready | failed`，核心列含 `kind`、`file_name`、`declared_mime`、`declared_size`、`rel_path`、`sha256`、`sniffed_mime`、`byte_size`、`received_bytes`、`error_code`、`last_access_at`、`created_at`、`updated_at`），并建索引 `idx_mail_att_cache_acct_status` 与 `idx_mail_att_cache_acct_lru` 支持低优队列调度与 `2 GB` 单账号 LRU 淘汰。
- **`v9`（云端已删除持久化与未缓存正文部分索引）**：
  - 按 `PRAGMA table_info('mail_message')` 幂等追加 `mail_message.remote_deleted_at TEXT`（固定宽度 ISO-8601 UTC，标记云端已删除或移动且未恢复的邮件，重启后不丢失，并保护其本机孤儿附件免受 `2 GB` LRU 自动淘汰与常规缓存清理误删）；
  - 新增部分索引 `idx_mail_message_unhydrated`（覆盖 `spam_state = 'clean' AND body_html_sanitized IS NULL AND body_text IS NULL AND remote_deleted_at IS NULL AND server_mid != ''`），支撑后台渐进式正文缓存按 `received_at DESC, message_id ASC` 高效推进。
- **`v10`（知识卡片修订历史）**：新增 `STRICT` 表 `mail_knowledge_revision`（记录知识卡片各版本快照并幂等回填存量行）。
- **`v11`（待办清单子步骤）**：按 `PRAGMA table_info('mail_todo')` 幂等追加 `mail_todo.substeps_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(substeps_json) = 1)`。
- **`v12`（定时晨报任务绑定）**：新增 `STRICT` 表 `mail_daily_schedule`（主键 `account_id`，持久化宿主调度器 `schedule_id`、`title`、`prompt`）。
- **`v13`（当前实装，默认工作区绑定、同邮件续聊与页内对话开关）**：
  - 新增 `STRICT` 表 `mail_workspace_binding`（`account_id` 主键、`workspace_id`、`default_directory`、`state CHECK(state IN ('bound', 'deleted_by_user'))`、`created_at`、`updated_at`）；
  - 新增 `STRICT` 表 `mail_message_session`（主键 `(account_id, message_id)`、`session_id`、`workspace_id`、`subject_snapshot`、`updated_at`，及索引 `idx_mail_message_session_acct_updated`、`idx_mail_message_session_acct_sid`）；
  - 按 `PRAGMA table_info('mail_settings')` 幂等追加 `mail_settings.embedded_chat_enabled INTEGER NOT NULL DEFAULT 1 CHECK(embedded_chat_enabled IN (0, 1))`。

```sql
CREATE TABLE mail_recall_confirmation (
  recall_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  expected_preview_hash TEXT NOT NULL CHECK(expected_preview_hash GLOB 'sha256:*'),
  state TEXT NOT NULL CHECK(state IN ('valid', 'consumed', 'expired', 'cancelled', 'failed')),
  expires_at TEXT NOT NULL,
  safe_result_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE mail_template (
  template_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  variables_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(variables_json) = 1),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
```

## 7. 并发、事务与逆拓扑数据清理

- **短事务边界**：所有写入使用 `BEGIN IMMEDIATE ... COMMIT` 包裹，严禁在事务内等待网络、模型或用户交互。
- **乐观锁冲突（`409`）**：`mail_draft.revision`、`mail_triage.version`、`mail_todo.version`、`mail_knowledge_card.version`、`mail_priority_rule.revision`、`mail_template.version` 更新必须带 `WHERE ... AND version/revision = ?`。
- **逆拓扑清理序（用户显式清除账号数据时）**：以 `ACCOUNT_PURGE_ORDER` 为唯一真源，按子表到父表逆序删除：`mail_message_session` → `mail_workspace_binding` → `mail_recall_request` / `mail_template` → `mail_commitment_receipt` / `mail_commitment` → `mail_daily_report_email` / `mail_daily_report` / `mail_daily_schedule` → `mail_triage` / `mail_todo` / `mail_knowledge_revision` / `mail_knowledge_card` / `mail_priority_rule` / `mail_priority_history_receipt` → Stage 1 子表 → `account_binding`（审计表 `mail_audit_event` 独立保留）；并在事务提交后经清理钩子删除对应 `<profileDir>/mail-attachments/acc_<accountHash>/` 磁盘目录。

## 8. 验收矩阵与待确认表

| 门禁 ID | 阶段 | 可判定断言 |
| --- | --- | --- |
| `M9-01` | Stage 1–4 | 全表 `STRICT` 与 `json_valid` 约束生效；前向迁移 `v1 → v2 → v3 → v4 → v5 → v6 → v7 → v8 → v9 → v10 → v11 → v12 → v13` 幂等且高版本库拒绝启动 |
| `M9-02` | Stage 1–4 | 跨 `account_id` 复合外键阻断与查询零串号；软解绑与逆拓扑清理无外键死锁 |
| `M9-03` | Stage 3 | `spam_state IN ('spam', 'unknown')` 邮件写入后 `mail_message_fts` 命中为 `0`；状态变为非 `clean` 时同事务清理索引 |
| `M9-04` | Stage 3–4 | 乐观锁旧 `version`/`revision` 返回 `409`；`mail_audit_event` 全链路零正文、零主题、零凭据 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040I-Q1` | 目标 `.dsh-version` 内嵌 Node/Electron 运行时对 `node:sqlite` `DatabaseSync` 与 `FTS5` 扩展的实机可用性核验 | DSH 平台组 | Stage 1 M1 建包前 / Stage 3 立项前 |
| `040I-Q2` | 本地邮件正文与附件缓存的默认保留周期与磁盘配额上限清理策略 | 产品负责人 / 平台组 | Stage 3 评审前 |
