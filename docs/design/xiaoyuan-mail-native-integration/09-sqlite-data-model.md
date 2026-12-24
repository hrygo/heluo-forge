# 模块 9：SQLite 本地数据模型、迁移边界与并发恢复详设（非 V1 规划存档）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040I |
| 文档名称 | 模块 9：SQLite 本地数据模型、迁移边界与并发恢复详设 |
| 版本 | V0.2.0 |
| 文档状态 | 非 V1 规划存档 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | **非 V1 规划存档**：V1.0 唯一实施与最小 SQLite 存储合同以 [模块 8：V1.0 基础邮件闭环实施合同](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。本文保留从 Zy-Mail 97 张历史表收敛出的 19 张 `STRICT` 业务表 + 1 张 `FTS5` 虚拟表扩展模型，仅作后续独立立项参考，不是现行 V1 实现要求或门禁通过证据。 |
| 模块状态 | 规划存档（非 V1；待后续重新立项） |

> **非 V1 规划存档声明**：所属主设计 [小原邮件（Zy-Mail）DSH 原生集成与体验改造方案](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040 V3.0.0）已将 V1.0 收敛为最小基础邮件闭环。V1.0 建表、约束与状态机严格以 [模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准；本文承接后 V1 扩展域（[模块 4](04-knowledge-workbench-and-priority-rules.md)、[模块 5](05-native-ecosystem-linkages.md)、[模块 7](07-native-tools-and-agent-skills.md)）重新立项时的数据模型输入。
>
> 编制依据：[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004` V1.0.0）、上游参考 Zy-Mail `v2.0.11`（`src/db/schema-v2.sql`，97 张历史演进表；仅作约束与字段语义参考，不在本仓构建范围，不代表原生实现已完成）。

---

## 1. 存储定位、所有权与安全红线

遵循 `CORP-DSH-ENG-004`（生效基线），`@heluo/forge-plugin-mail` 的持久化模型遵守以下五条硬边界：

1. **独立业务库，严禁混入凭据库**：本插件使用独立的 SQLite 业务数据库，绝不写入 `@heluo/forge-core-credentials-keychain` 管理的凭据库，也不借用凭据包私有密钥。邮箱会话、令牌、Cookie、SID 与 API Key 唯一归口宿主 `ctx.iam` / `ctx.credentials`，业务库仅保存非秘密的 `account_scope` 标识。
2. **存储位置与账户隔离**：数据库文件位于平台用户数据目录且**在 Git 工作区与安装目录之外**（如 `<userData>/forge-mail/<account_scope>/mail.sqlite`），单账号一库，配合表级 `account_scope` 列实现双重防串号；不置于网络共享目录，不支持多主机直连同一文件。
3. **运行时与连接契约**：默认采用 `node:sqlite` 的 `DatabaseSync`（建包前须在目标 `.dsh-version` / Electron Node 运行时实测确认可用性与 FTS5 编译选项）。连接由 Host 模块唯一创建与关闭，显式执行以下 `PRAGMA`（不依赖编译默认值）：
   - `PRAGMA foreign_keys = ON;`
   - `PRAGMA busy_timeout = 5000;`
   - `PRAGMA journal_mode = WAL;`
   - `PRAGMA synchronous = NORMAL;`
4. **全量 `STRICT` 与参数绑定**：全部常规业务表声明 `STRICT`；全部外部输入使用预编译参数绑定，动态排序字段仅允许白名单映射，禁止拼接 SQL。
5. **零正文审计与垃圾邮件隔离**：审计表（`mail_audit_events`）严禁写入邮件正文、主题明文、附件二进制或任何令牌；全文索引 `emails_fts` 仅索引非垃圾邮件（`is_spam = 0`）的元数据与脱敏摘要，不将垃圾邮件纳入搜索或 Agent 召回面。

---

## 2. 从 Zy-Mail 97 张表的精简剪裁策略

上游 Zy-Mail `v2.0.11` 因多代迁移与双态兼容累积了 **97 张表**。本文扩展模型将其收敛为 **19 张 `STRICT` 业务表 + 1 张 `FTS5` 虚拟表**（共 20 张表）：

| 处置类别 | 上游 Zy-Mail 典型表 | 原生插件处置与理由 |
| --- | --- | --- |
| **继承并强化约束** | `emails`、`attachments`、`mail_drafts`、`mail_draft_revisions`、`mail_approval_requests`、`mail_delivery_attempts`、`mail_recall_approval_requests`、`action_items`、`contact_bindings`、`priority_rule_history_receipts`、`schema_migrations` | 保留核心不可变修订、哈希绑定、幂等 `request_id`、`lease_expires_at`、乐观锁 `version`/`revision` 与 `thread_source` 语义；补齐 `STRICT`、`account_scope`、`provenance` 与统一时间戳（ISO-8601 UTC TEXT）。 |
| **合并与新增** | `webui_sync_state`/`webui_sync_failures`、`human_compose_*`、`knowledge_*` | 合并为 `mail_sync_state` / `mail_sync_failures`、`mail_knowledge_cards`、`mail_priority_rules`；新增 `mail_send_jobs`（承接 4.5s `PENDING_UNDO` 与中断恢复状态机）与 `mail_audit_events`（零正文审计）。 |
| **彻底摒弃** | `workspace_migration_*`、`workspace_shadow_*`、`workspace_projection_*`、`*_next`、`pipeline_*`、`spam_stats`/`spam_tokens`、`legacy_file_sources`、飞书/Obsidian 字段（`feishu_task_id` / `obsidian_task`） | 不背负旧双态迁移、影子重放、旧管线与外部通道历史包袱。注：全量字段 `mail_oab_contact`（含 `mobile` 与 `raw_oab_json`）与 `mail_contact_binding` 已提升纳入 V1.0 [模块 8](08-v1-implementation-contract.md) 支撑 14 级收件人排序；每日晨报持久化表（`mail_daily_report`、`mail_daily_report_email`、`mail_daily_schedule`）已独立沉淀在[模块 10](10-native-daily-briefing.md)。 |

---

## 3. 六域 19 `STRICT` 表 + 1 `FTS5` 总览

| 域 | 表名 | 主键 | 关键约束 / 用途 |
| --- | --- | --- | --- |
| 1. 元数据与同步 | `schema_migrations` | `version` | 迁移版本与 SHA-256 校验和 |
| | `mail_sync_state` | `(account_scope, folder_key)` | 分页与增量同步水位分离（见模块 2/6） |
| | `mail_sync_failures` | `failure_id` | 同步失败与有界重试队列 |
| 2. 邮件、会话与附件 | `emails` | `email_id` | 唯一 `api_mid` / `rfc_message_id`、`thread_source`、`is_spam`、`direction` |
| | `email_attachments` | `attachment_id` | 仅存不透明引用与相对路径/SHA-256，不存二进制 |
| | `email_triage` | `email_id` | 优先级、`manual_override`、归档、稍后提醒、乐观锁 `version` |
| | `emails_fts`（FTS5） | `rowid` | 仅索引非垃圾邮件元数据与摘要 |
| 3. 草稿与不可变修订 | `mail_drafts` | `draft_id` | 草稿头、当前修订、来源 `provenance`、状态 |
| | `mail_draft_revisions` | `revision_id` | 不可变修订、`draft_digest`、收件人 JSON、正文 |
| | `mail_draft_attachments` | `(revision_id, attachment_id)` | 修订与受控附件引用绑定 |
| 4. 审批、发送与撤回 | `mail_approval_requests` | `request_id` | 绑定 `draft_id`/`revision_id`/`draft_digest`/`policy_fingerprint` |
| | `mail_send_jobs` | `job_id` | 4.5s `PENDING_UNDO` 持久化作业与中断恢复 |
| | `mail_delivery_attempts` | `delivery_id` | 唯一 `request_id` 幂等锁、租约、`stage`、`SENT_UNKNOWN` |
| | `mail_recall_approvals` | `recall_id` | 已发邮件 `expected_preview_hash` 撤回审批单 |
| 5. 工作台与规则 | `mail_todos` | `todo_id` | `open`/`waiting`/`done`、`provenance`、`version` 乐观锁 |
| | `mail_knowledge_cards` | `card_id` | `draft`/`confirmed`/`archived`（Agent 禁置 `confirmed`） |
| | `mail_priority_rules` | `rule_id` | 有序固定规则、`ordinal`、`revision` 乐观锁 |
| | `mail_priority_history_receipts` | `preview_token` | 历史重算预览令牌、基础版本、跳过人工分诊与垃圾统计 |
| 6. 联系人与审计 | `contact_bindings` | `(account_scope, normalized_name)` | 用户显式保存的本地首选绑定 |
| | `mail_audit_events` | `event_id` | 零正文、零主题、零令牌的追加式审计记录 |

---

## 4. 核心 DDL 定义（SQLite `STRICT`）

### 4.1 元数据与同步域

```sql
CREATE TABLE schema_migrations (
  version     TEXT PRIMARY KEY,
  checksum    TEXT NOT NULL,
  applied_at  TEXT NOT NULL
) STRICT;

CREATE TABLE mail_sync_state (
  account_scope  TEXT NOT NULL,
  folder_key     TEXT NOT NULL,
  sync_cursor    TEXT,
  page_cursor    TEXT,
  last_synced_at TEXT,
  last_error     TEXT,
  PRIMARY KEY (account_scope, folder_key)
) STRICT;

CREATE TABLE mail_sync_failures (
  failure_id    TEXT PRIMARY KEY,
  account_scope TEXT NOT NULL,
  folder_key    TEXT NOT NULL,
  api_mid       TEXT,
  error_code    TEXT NOT NULL,
  retry_count   INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at TEXT,
  created_at    TEXT NOT NULL
) STRICT;
```

### 4.2 邮件、会话、附件与 FTS5 域

```sql
CREATE TABLE emails (
  email_id            TEXT PRIMARY KEY,
  account_scope       TEXT NOT NULL,
  api_mid             TEXT NOT NULL,
  rfc_message_id      TEXT,
  folder_key          TEXT NOT NULL,
  direction           TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  is_spam             INTEGER NOT NULL DEFAULT 0 CHECK (is_spam IN (0, 1)),
  is_read             INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  local_read_override INTEGER NOT NULL DEFAULT 0 CHECK (local_read_override IN (0, 1)),
  subject             TEXT NOT NULL,
  from_addr           TEXT,
  from_name           TEXT,
  to_json             TEXT NOT NULL CHECK (json_valid(to_json) = 1),
  cc_json             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cc_json) = 1),
  sent_at             TEXT,
  in_reply_to         TEXT,
  references_hdr      TEXT,
  thread_id           TEXT,
  thread_source       TEXT CHECK (thread_source IN ('server', 'header', 'provisional') OR thread_source IS NULL),
  snippet             TEXT NOT NULL DEFAULT '',
  text_body           TEXT NOT NULL DEFAULT '',
  html_body_sanitized TEXT,
  has_attachment      INTEGER NOT NULL DEFAULT 0 CHECK (has_attachment IN (0, 1)),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE (account_scope, api_mid)
) STRICT;

CREATE TABLE email_attachments (
  attachment_id    TEXT PRIMARY KEY,
  account_scope    TEXT NOT NULL,
  email_id         TEXT NOT NULL REFERENCES emails(email_id) ON DELETE CASCADE,
  file_name        TEXT NOT NULL,
  mime_type        TEXT NOT NULL,
  byte_size        INTEGER NOT NULL CHECK (byte_size >= 0),
  sha256           TEXT,
  storage_rel_path TEXT,
  extracted_text   TEXT,
  is_inline        INTEGER NOT NULL DEFAULT 0 CHECK (is_inline IN (0, 1)),
  created_at       TEXT NOT NULL
) STRICT;

CREATE TABLE email_triage (
  email_id        TEXT PRIMARY KEY REFERENCES emails(email_id) ON DELETE CASCADE,
  account_scope   TEXT NOT NULL,
  priority        TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0', 'P1', 'P2')),
  manual_override INTEGER NOT NULL DEFAULT 0 CHECK (manual_override IN (0, 1)),
  is_starred      INTEGER NOT NULL DEFAULT 0 CHECK (is_starred IN (0, 1)),
  is_watched      INTEGER NOT NULL DEFAULT 0 CHECK (is_watched IN (0, 1)),
  archived_at     TEXT,
  snoozed_until   TEXT,
  rule_id         TEXT,
  version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at      TEXT NOT NULL
) STRICT;

-- 仅索引非垃圾邮件（is_spam = 0）元数据与摘要，由 Host 写入事务同步维护
CREATE VIRTUAL TABLE emails_fts USING fts5(
  email_id UNINDEXED,
  account_scope UNINDEXED,
  subject,
  from_name,
  from_addr,
  snippet
);
```

### 4.3 写信草稿与不可变修订域

```sql
CREATE TABLE mail_drafts (
  draft_id            TEXT PRIMARY KEY,
  account_scope       TEXT NOT NULL,
  current_revision_id TEXT,
  status              TEXT NOT NULL DEFAULT 'draft' CHECK (
                        status IN ('draft', 'pending_approval', 'sending', 'sent', 'sent_unknown', 'soft_cancelled')
                      ),
  provenance          TEXT NOT NULL DEFAULT 'human' CHECK (
                        provenance IN ('human', 'ai_assisted', 'ai_generated')
                      ),
  reply_to_email_id   TEXT REFERENCES emails(email_id) ON DELETE SET NULL,
  reply_mode          TEXT CHECK (reply_mode IN ('new', 'reply', 'reply_all', 'forward') OR reply_mode IS NULL),
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
) STRICT;

CREATE TABLE mail_draft_revisions (
  revision_id   TEXT PRIMARY KEY,
  draft_id      TEXT NOT NULL REFERENCES mail_drafts(draft_id) ON DELETE CASCADE,
  revision_no   INTEGER NOT NULL CHECK (revision_no >= 1),
  to_json       TEXT NOT NULL CHECK (json_valid(to_json) = 1),
  cc_json       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cc_json) = 1),
  bcc_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(bcc_json) = 1),
  subject       TEXT NOT NULL,
  body_text     TEXT NOT NULL,
  draft_digest  TEXT NOT NULL,
  dlp_status    TEXT NOT NULL CHECK (dlp_status IN ('pass', 'blocked', 'unavailable')),
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  UNIQUE (draft_id, revision_no)
) STRICT;

CREATE TABLE mail_draft_attachments (
  revision_id   TEXT NOT NULL REFERENCES mail_draft_revisions(revision_id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL,
  file_name     TEXT NOT NULL,
  byte_size     INTEGER NOT NULL CHECK (byte_size >= 0),
  sha256        TEXT NOT NULL,
  source_kind   TEXT NOT NULL CHECK (source_kind IN ('upload', 'mail_ref', 'dop_ref')),
  PRIMARY KEY (revision_id, attachment_id)
) STRICT;
```

### 4.4 审批、4.5s 延迟发送作业与撤回域

```sql
CREATE TABLE mail_approval_requests (
  request_id            TEXT PRIMARY KEY,
  account_scope         TEXT NOT NULL,
  draft_id              TEXT NOT NULL REFERENCES mail_drafts(draft_id) ON DELETE RESTRICT,
  revision_id           TEXT NOT NULL REFERENCES mail_draft_revisions(revision_id) ON DELETE RESTRICT,
  expected_draft_digest TEXT NOT NULL,
  policy_fingerprint    TEXT NOT NULL,
  purpose               TEXT NOT NULL CHECK (purpose IN ('ui_send', 'agent_send_request')),
  status                TEXT NOT NULL CHECK (
                          status IN ('pending', 'approved', 'rejected', 'revoked', 'expired', 'consumed')
                        ),
  force_confirmed       INTEGER NOT NULL DEFAULT 0 CHECK (force_confirmed IN (0, 1)),
  approved_by           TEXT,
  approved_at           TEXT,
  expires_at            TEXT NOT NULL,
  created_at            TEXT NOT NULL
) STRICT;

CREATE TABLE mail_send_jobs (
  job_id               TEXT PRIMARY KEY,
  account_scope        TEXT NOT NULL,
  draft_id             TEXT NOT NULL REFERENCES mail_drafts(draft_id) ON DELETE RESTRICT,
  revision_id          TEXT NOT NULL REFERENCES mail_draft_revisions(revision_id) ON DELETE RESTRICT,
  approval_request_id  TEXT REFERENCES mail_approval_requests(request_id) ON DELETE RESTRICT,
  expected_draft_digest TEXT NOT NULL,
  state                TEXT NOT NULL CHECK (
                         state IN (
                           'pending_undo', 'cancelled', 'dispatching', 'sent',
                           'failed', 'sent_unknown', 'interrupted_needs_resubmit'
                         )
                       ),
  cancel_before        TEXT NOT NULL,
  cancelled_at         TEXT,
  started_at           TEXT,
  finished_at          TEXT,
  safe_error_code      TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
) STRICT;

CREATE TABLE mail_delivery_attempts (
  delivery_id         TEXT PRIMARY KEY,
  account_scope       TEXT NOT NULL,
  request_id          TEXT NOT NULL UNIQUE,
  job_id              TEXT NOT NULL REFERENCES mail_send_jobs(job_id) ON DELETE RESTRICT,
  expected_draft_digest TEXT NOT NULL,
  stage               TEXT NOT NULL CHECK (
                        stage IN ('prepared', 'remote_started', 'accepted', 'verified', 'not_sent', 'unknown')
                      ),
  lease_expires_at    TEXT,
  server_api_mid      TEXT,
  server_rfc_msg_id   TEXT,
  safe_error_code     TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
) STRICT;

CREATE TABLE mail_recall_approvals (
  recall_id             TEXT PRIMARY KEY,
  account_scope         TEXT NOT NULL,
  email_id              TEXT NOT NULL REFERENCES emails(email_id) ON DELETE RESTRICT,
  expected_preview_hash TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (
                          status IN ('pending', 'approved', 'consumed', 'expired', 'changed', 'failed')
                        ),
  approved_by           TEXT,
  approved_at           TEXT,
  expires_at            TEXT NOT NULL,
  safe_result_code      TEXT,
  created_at            TEXT NOT NULL
) STRICT;
```

### 4.5 工作台、待办、知识与确定性规则域

```sql
CREATE TABLE mail_todos (
  todo_id       TEXT PRIMARY KEY,
  account_scope TEXT NOT NULL,
  email_id      TEXT REFERENCES emails(email_id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  notes         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'done')),
  priority      TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal')),
  planned_for   TEXT,
  provenance    TEXT NOT NULL DEFAULT 'human' CHECK (provenance IN ('human', 'ai_assisted')),
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE mail_knowledge_cards (
  card_id       TEXT PRIMARY KEY,
  account_scope TEXT NOT NULL,
  email_id      TEXT REFERENCES emails(email_id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  summary       TEXT NOT NULL,
  tags_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json) = 1),
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'archived')),
  provenance    TEXT NOT NULL DEFAULT 'human' CHECK (provenance IN ('human', 'ai_assisted')),
  version       INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE mail_priority_rules (
  rule_id       TEXT PRIMARY KEY,
  account_scope TEXT NOT NULL,
  ordinal       INTEGER NOT NULL CHECK (ordinal >= 1),
  name          TEXT NOT NULL,
  target_level  TEXT NOT NULL CHECK (target_level IN ('P0', 'P1', 'P2')),
  rule_json     TEXT NOT NULL CHECK (json_valid(rule_json) = 1),
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  revision      INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE mail_priority_history_receipts (
  preview_token       TEXT PRIMARY KEY,
  account_scope       TEXT NOT NULL,
  base_rules_revision INTEGER NOT NULL,
  affected_count      INTEGER NOT NULL CHECK (affected_count >= 0),
  skipped_manual      INTEGER NOT NULL DEFAULT 0 CHECK (skipped_manual >= 0),
  skipped_spam        INTEGER NOT NULL DEFAULT 0 CHECK (skipped_spam >= 0),
  applied_at          TEXT,
  expires_at          TEXT NOT NULL,
  created_at          TEXT NOT NULL
) STRICT;
```

### 4.6 本地联系人绑定与零正文审计域

```sql
CREATE TABLE contact_bindings (
  account_scope   TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  email           TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (account_scope, normalized_name)
) STRICT;

-- 严格零正文、零主题、零令牌：仅记录动作、对象 ID、状态与摘要校验码
CREATE TABLE mail_audit_events (
  event_id      TEXT PRIMARY KEY,
  account_scope TEXT NOT NULL,
  actor_id      TEXT NOT NULL,
  action        TEXT NOT NULL,
  object_type   TEXT NOT NULL,
  object_id     TEXT NOT NULL,
  outcome       TEXT NOT NULL CHECK (outcome IN ('ok', 'blocked', 'failed', 'unknown')),
  reason_code   TEXT,
  digest_ref    TEXT,
  created_at    TEXT NOT NULL
) STRICT;

-- 核心检索与排序索引
CREATE INDEX idx_emails_folder_sent ON emails(account_scope, folder_key, is_spam, sent_at DESC);
CREATE INDEX idx_emails_thread ON emails(account_scope, thread_id, sent_at ASC);
CREATE INDEX idx_triage_priority ON email_triage(account_scope, priority, archived_at, snoozed_until);
CREATE INDEX idx_send_jobs_state ON mail_send_jobs(account_scope, state, cancel_before);
CREATE INDEX idx_approval_draft ON mail_approval_requests(account_scope, draft_id, status);
CREATE INDEX idx_rules_ordinal ON mail_priority_rules(account_scope, enabled, ordinal ASC);
CREATE INDEX idx_audit_created ON mail_audit_events(account_scope, created_at DESC);
```

---

## 5. 事务、并发、崩溃恢复与生命周期规则

1. **短事务边界**：所有写入使用 `BEGIN IMMEDIATE ... COMMIT` 包裹，严禁在事务内等待网络请求、LLM 调用或用户交互。
2. **4.5s `PENDING_UNDO` 中断恢复语义**：Host 重启扫描 `mail_send_jobs`：
   - `state = 'pending_undo'` 且当前时间 `> cancel_before`（尚未开始远端投递）：一律置为 **`interrupted_needs_resubmit`**，**禁止自动补发**，须重新执行 `SendGate` 预检并由用户重新提交。
   - `state = 'dispatching'` 且关联 `mail_delivery_attempts.stage IN ('remote_started', 'unknown')`：一律置为 **`sent_unknown`**，保留原 `request_id`，**禁止盲重试**，引导用户核验已发送箱。
3. **乐观锁冲突（`409`）**：`mail_drafts.revision`、`mail_todos.version`、`mail_knowledge_cards.version`、`mail_priority_rules.revision` 更新语句必须带 `WHERE ... AND version = ?`，影响行数为 `0` 时显式返回并发冲突错误。
4. **权限隔离约束**：`mail_approval_requests` 中 `approved_by`/`status = 'approved'` 与 `mail_recall_approvals` 审批写入只允许 UI HITL 服务模块执行；`src/tools/` 对应的 `MailAgentService` 不持有这些表的写入口（与 `040G §3.5` 对齐）。
5. **备份、清理与删除**：按 `account_scope` 分库存储，支持注销/切换账号时整体关闭连接后隔离或删除对应目录（含 `-wal` / `-shm` sidecar 文件）；不提供未经校验的跨设备数据库同步。

---

## 6. 未决事项与截止门禁（后 V1 扩展立项前）

| 编号 | 待确认事项 | 责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040I-Q1` | 目标 `.dsh-version` 内嵌 Node/Electron 运行时对 `node:sqlite` `DatabaseSync` 与 `FTS5` 扩展的实机可用性验证 | 平台组 | 扩展域重新立项前 |
| `040I-Q2` | 本地数据库是否需要启用表级/文件级静态加密（当前 `CORP-DSH-ENG-004` 默认不假定 SQLite 文件自身加密） | 安全合规 / 平台组 | 扩展域评审前 |
| `040I-Q3` | `emails` 正文与附件提取文本的默认本地保留周期与磁盘配额上限清理策略 | 产品负责人 / 平台组 | 扩展域联调前 |

---

## 7. 后 V1 目标验收矩阵（非 V1 验收门禁；重新立项后执行）

| 门禁 ID | 验证项 | 可判定断言 |
| --- | --- | --- |
| `M9-01` | `STRICT` DDL 与外键/检查约束 | 内存及临时文件库建表成功；违背 `CHECK`/`UNIQUE`/`FK` 均抛错；`PRAGMA foreign_keys` 返回 `1` |
| `M9-02` | 多账号隔离与零凭据 | 跨 `account_scope` 查询零串号；全库字段与写入内容扫描零密码/Cookie/SID/Token |
| `M9-03` | FTS5 垃圾邮件隔离 | 插入 `is_spam = 1` 邮件后，`emails_fts` 命中数为 `0`；`is_spam` 变更触发同步增删 |
| `M9-04` | `PENDING_UNDO` 中断恢复与幂等 | 模拟进程重启跨过 `cancel_before` 后作业变为 `interrupted_needs_resubmit` 且未发起投递；`mail_delivery_attempts` 重复 `request_id` 被 `UNIQUE` 阻断；`sent_unknown` 不盲重试 |
| `M9-05` | 乐观锁与历史重算 | 并发旧 `version`/`revision` 写入返回 `409`；历史重算跳过 `manual_override = 1` 与 `is_spam = 1` |
| `M9-06` | 零正文审计 | 模拟发送/审批/阻断/撤回全链路后，检查 `mail_audit_events` 不含邮件正文、主题明文或令牌 |
