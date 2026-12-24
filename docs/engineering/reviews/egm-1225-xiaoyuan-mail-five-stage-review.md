# 小原邮件 DSH 原生集成方案（CORP-DSH-DESIGN-040）五维立体审查与优化报告

- **审查日期**：2026-12-25
- **审查范围**：主设计 `040`、`01`–`03`、`06`–`10`、`docs/design/README.md`
- **参照基线**：HeLuoForge 仓内技能实践（`req-clarify`、`issue-delivery`）、Zy-Mail 源码（`contact-bindings.js`、`participant-names.js`、`mail-signature.js`、`thread-subject-advisory.js`、`search-normalize.js`、`search-ranking.js`、`priority-rule-matcher.js`、`mail-delivery-reconcile.js`、`sync-contacts.js`）以及 Agent Skills / MCP 安全领域规范（OWASP LLM01:2026、Meta Agents Rule of Two、CaMeL 双 LLM 隔离、EchoLeak CVE-2025-32711）。
- **状态说明**：本文仅记录设计审查与文档优化结果；当前尚无 `@heluo/forge-plugin-mail` 实现包或实机验收证据。

## 1. 五维审查结论

### 维度一：宏观架构与范围收敛（Zoom Out & Architecture）
- **优势**：V1.0 唯一实施合同（模块 8）清晰收口 16 张 SQLite 表与最小闭合主线；模块 10（`040J`）独立剥离 Obsidian/飞书/旧 CLI，以 3 张 `STRICT` 表承接原生晨报与研判工作台；`§1.4` 确立“既有资产继承 + DSH 原生融合”全局原则。
- **已修复问题**：
  - 模块 1（`01`）`settings.section` 仍沿用旧描述，未同步 OAB 同步间隔、联系人绑定、纯文本签名及模块 10 晨报调度卡片，边界分工也遗漏模块 10；已更新对齐。
  - 模块 8（`08`）经典 SQLite 表风格与模块 10 `STRICT` 风格混用缺少说明；已在 `08 §6` 补充兼容性与隔离说明。

### 维度二：契约清晰度与可执行性（Comprehension）
- **已修复问题**：
  - **`DELETE /contact-bindings/:normalizedName` 路径编码隐患（🔴/🟡）**：中文姓名、空格或 `/` 易触发反代/路由解码异常；已在 `08 §5` 改为查询参数 `DELETE /contact-bindings?name=`。
  - **`mail_daily_report` 游标与摘要未定型（🟡）**：`10 §5.2` 原先仅写 `cursor_start TEXT` / `report_hash TEXT`；已明确为复合游标元组 `{"receivedAt":<epoch_ms>,"messageId":"<id>"}` 与 `"sha256:" + lowercase(SHA-256(RFC 8785 JCS(payload)))`。
  - **`mail_daily_schedule` 时间校验与休眠补偿缺失（🟡）**：已为 `time_of_day` 增加 `CHECK(time_of_day GLOB '[0-2][0-9]:[0-5][0-9]')` 并明确休眠/IAM 过期时“最多补跑一次增量窗口、结果取回复核授权主体”。
  - **`PUT /signature` 缺少字节上限（🟡）**：已在 `03 §2.3` 与 `08 §5` 固定上限 `8192` UTF-8 字节。

### 维度三：安全纵深与设计批判（Design Critique）
- **已修复问题**：
  - **OAB 全量缓存与私有模型边界（已按确认口径修正）**：`ctx.llm` 为企业私有模型，**允许**在业务需要时按需传入 `mail_oab_contact.mobile` 与 `raw_oab_json`；`mail_audit_event` 与非授权外部出口仍严格禁止写入上述 PII 字段，且会话 Cookie、令牌与系统路径仍不入模型。
  - **模块 10 Rule of Two / 双 LLM 隔离（🟡）**：无人值守晨报同时接触不可信外部邮件 `[A]` 与私人收件箱 `[B]`，已在 `10 §2` 硬性规定严禁挂载任何外发/写状态工具 `[C]`，仅允许结构化 JSON 提取且不得将外部邮件文本写入长期记忆或系统提示。
  - **不可见 Unicode 净化（🟡）**：对照 OWASP LLM01:2026 / EchoLeak（CVE-2025-32711），已在 `08 §6`、`03 §2.2` 与 `10 §2` 补充剥离零宽及标签控制字符（`U+E0000–E007F`、`U+FE00–FE0F`、`U+200B`/`200C`/`200D`/`2060`）。
  - **模块 7 最佳实践补强（🟡）**：新增 `07 §4.4`，固化“可见不等于授权”、依赖短路表、Agent Skills 渐进披露（`<500` 行 / 1 层 `references/`）、MCP `ToolAnnotations` 仅作 UX 提示以及精确调用绑定 HITL 审批（`{caller, tool, canonical_draft_hash, nonce, policy_version, expiry}`）。

### 维度四：Zy-Mail 既有资产融合创新（Intermediate Zoom Out）
- **已直接吸收至本轮文档优化**：
  - **`sync-contacts.js` 分页与原子替换**：`08 §6` 补齐 `PAGE_SIZE = 500`、`PAGE_ATTEMPTS = 3`（指数退避 `500 * 2^(attempt-1)` ms）、页间节流 `200ms`，并要求全量拉取成功后原子替换旧快照，防止中途失败清空有效通讯录。
  - **`thread-subject-advisory.js` 线索断开提醒**：`03 §2.2` 与 `08 §6` 吸收非阻塞提醒 `SUBJECT_BREAKS_THREAD`（Coremail 按主题聚合会话，改题时提醒不阻断）。
  - **`mail-delivery-reconcile.js` 人工核销闭环**：`03 §5` 与 `08 §5` 新增 IAM 复核的 `POST /send-jobs/:id/resolve`（`confirm_sent` / `mark_failed` / `dismiss`，绝不调用 `DeliveryPort` 或自动重发），消除 M0 缺少关联查询时 `sent_unknown` 的交互死胡同。
- **已补入模块 4（`04-knowledge-workbench-and-priority-rules.md`）规划契约**：
  - `search-ranking.js`：软字段权重（`sender 3.0 / subject 2.5 / body 1.0 / attachment_names 1.5 / attachment_summaries 0.5`）+ `tfSaturation = 1.2` + 45 天线性衰减保底 `0.35`（仅依赖 `julianday()`，无 math 扩展依赖风险）+ 翻页冻结 `reference` 时间戳。
  - `search-normalize.js`：跨空白符归一化（含 `\u00a0`、`\u3000`）与 `compactSearchTextWithMap` UTF-16 高亮索引回映。
  - `priority-rule-matcher.js`：纯无状态优先级规则快照（上限 `200` 条、`sender exact` 优先且仅在需要 `keyword` 规则时惰性拼接 `subject + text`）。

### 维度五：实施就绪度验证（Implementation Readiness）
- **已执行校验**：
  - `git diff --check -- docs/design/`：通过（exit code `0`）。
  - 内存 SQLite 建表校验（`08` + `10`）：**19 张表**全部创建成功（`account_binding`、`mail_audit_event`、`mail_contact_binding`、`mail_daily_report`、`mail_daily_report_email`、`mail_daily_schedule`、`mail_dlp_eval`、`mail_draft`、`mail_draft_revision`、`mail_folder`、`mail_message`、`mail_meta`、`mail_oab_contact`、`mail_protected_policy`、`mail_send_attempt`、`mail_send_confirmation`、`mail_send_job`、`mail_sent_evidence`、`mail_signature`），`foreign_keys = 1`。
  - `node scripts/check-docs.mjs .`：针对 `040` 套件及 `docs/design/README.md` 零报错（全仓其余告警仅来自既有的历史归档审查报告）。
- **外部前置阻塞（未变）**：实网联调与默认启用仍受限于 M0 宿主 `HostCoremailSessionPort` 批准版本与受控账号验收证据。

## 2. 第三轮跨文档一致性审查与修复（2026-12-25）

针对前两轮优化后的跨文档漂移与实施陷阱执行第三轮扫描，共发现并直接修复 **4 处实操缺陷**：

1. **`08` `POST /send-jobs/:id/resolve` 缺少落盘列与状态迁移定义（🔴）**：在 `mail_send_job` 新增 `manual_resolution`（`CHECK IN ('confirm_sent','mark_failed','dismiss')`）与 `resolved_at`，保留 `mail_sent_evidence` 仅存服务端强证据的纯净语义；同步更新 `08 §8.3` `sent_unknown` 状态迁移规则。
2. **`08` §5 `PATCH /drafts/:id` 与 `POST /drafts/:id/send` 缺少 `warnings?` 声明（🔴）**：补齐与 `08 §6`（`SUBJECT_BREAKS_THREAD`）一致的响应契约字段。
3. **`08` §6 `mail_message` 缺少排序与晨报游标复合索引（🟡）**：新增 `mail_message_acct_state_dir_recv(account_id, spam_state, direction, received_at DESC, message_id DESC)`，同时加速 V1 14 级收件人排序与模块 10 `briefing-prep.mjs` 复合游标增量扫描。
4. **`02` 与 `06` 同步对齐（🟡）**：`02 §3.2` 补齐不可见 Unicode 净化规则（与 `08 §6` 一致）；`06 §3.3.1` 与数据归属表同步 OAB 分页原子替换策略及企业私有模型 `ctx.llm` 按需读取口径。

## 3. 第四轮隔离上下文五维审查与修复（2026-12-25）

使用两个独立隔离上下文审查代理分别对 `08-v1-implementation-contract.md` 与 `10-native-daily-briefing.md` 执行五维审查，共修复 **17 项核心缺陷**（另同步 `03` 与 `08` 内部一致项）：

### `08-v1-implementation-contract.md`（12 项 + 表格竖线与 `dataEpoch` 同步）
1. 新增稳定错误码 `SEND_NOT_RESOLVABLE`。
2. `GET /messages` 明确 `cursor` 为 `(received_at, message_id)` keyset 游标，并新增复合索引 `mail_message_acct_folder_recv(account_id, folder_id, received_at DESC, message_id DESC)`。
3. `GET /messages/:id` 修正 `bodyView.kind` 为 `"html/text"`（同时修复 Markdown 表格未转义竖线错误），并明确 `viewRef` 为绑定当前账号且校验 IAM 的不透明引用。
4. `POST /drafts/:id/send` 带 `confirmationId` 时转发至同一原子消费事务；`POST /confirmations/:id/confirm` 返回 `sendJobId` 并原子校验 `draft.state='active'`、`revision`、`digest`、`protected_version`、`rule_set_version`、`expires_at > now`；`GET /send-jobs/:id` 补齐 `sendJobId`、`manualResolution?`、`resolvedAt?`；`reconcile` 与 `resolve` 均强制 `BEGIN IMMEDIATE` + `WHERE state='sent_unknown'`（非未知态 `resolve` 返回 `409 SEND_NOT_RESOLVABLE`）。
5. `DELETE /contact-bindings?name=` 与 `PUT` 共享 `normalizeBindingName(name)`，不存在时幂等返回 `{deleted:false}`。
6. 强化 `mail_draft.draft_digest` `CHECK` 为 71 字符小写十六进制（`length(draft_digest) = 71 AND draft_digest GLOB 'sha256:*' AND substr(draft_digest, 8) NOT GLOB '*[^0-9a-f]*'`）。
7. `mail_draft_revision` 增加 `account_id` 与 `UNIQUE(account_id, draft_id, revision)`；`mail_dlp_eval`、`mail_send_confirmation`、`mail_send_job` 全部升级为复合外键 `FOREIGN KEY(account_id, draft_id, revision) REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT`。
8. 从部分唯一索引 `mail_one_effective_job_per_revision` 中移除 `'failed_known'`，允许已知未发出失败后在同一修订重试。
9. 移除 `mail_sent_evidence` 上冗余的 `UNIQUE(job_id, server_message_id)`。
10. 明确 OAB 分页同步采用内存暂存 + 每账号单飞锁 + 短 `BEGIN IMMEDIATE` 原子替换；账号解绑默认软停用（`active = 0`），物理删除必须自底向上显式执行以避免 `CASCADE`/`RESTRICT` 冲突。
11. 明确 `mail_signature` 仅在 `POST /drafts` 时快照附加进 `text_body`（投递阶段绝不再读取 `mail_signature`），并同步更新 `03 §2.3`；扩展不可见 Unicode/Bidi 净化字符集（`U+E0000–E007F`、`U+E0100–E01EF`、`U+FE00–FE0F`、`U+FEFF`、`U+00AD`、`U+034F`、`U+200B–200F`、`U+202A–202E`、`U+2060`、`U+2066–2069`）。
12. 统一收件人 14 级排序缓存失效键为 `(account_id, dataEpoch)`，清理 `08 §2`、`§4.1`、`§7.3` 中残留的旧 `COUNT(*) + MAX(updated_at)` 描述。

### `10-native-daily-briefing.md`（5 项）
1. 将不可见 Unicode/Bidi/C0-C1 净化扩展至**所有**不可信字段（`subject`、发件人显示名、正文、`thread_peers`、引用区）；将循环依赖模型输出 `P0/P1/P2` 的截断规则改为确定性预分档（直达 `To` 且非例行主题 `4000` 字，其余 `2000` 字）；补齐输出通道净化与带 TTL 租约的每账号单飞锁（`409 BRIEFING_IN_FLIGHT`）。
2. 增量游标仅读取 `status = 'ready'` 并做重叠回溯去重；移除不存在的 `thread_id`，改为从 `raw_headers_whitelist_json` 提取 `In-Reply-To`/`References`/`Message-ID`（限近 30 天、最多 5 封）。
3. 强制 `GET /briefings/schedule` 先于 `GET /briefings/:runId` 注册；补齐 `limit`（默认 `20`/最大 `100`）与 `(report_date, batch_seq)` 游标；`mode:"window"` 严禁修改增量游标（`sinceAt` ISO-8601 UTC 或 epoch ms，上限 7 天）；明确 `GET /messages/:id/briefing-insight` 决胜排序（`r.status = 'ready' ORDER BY r.created_at DESC, r.report_date DESC, r.batch_seq DESC LIMIT 1`）。
4. `mail_daily_report` 增加 `UNIQUE(account_id, run_id)`，`mail_daily_report_email` 升级为复合外键 `FOREIGN KEY(account_id, run_id) REFERENCES mail_daily_report(account_id, run_id) ON DELETE CASCADE`；修复 `mail_daily_schedule.time_of_day` `CHECK` 为 `GLOB '[0-1][0-9]:[0-5][0-9]' OR GLOB '2[0-3]:[0-5][0-9]'`（拒绝 `'24:00'`）。
5. 固定 `report_date` 使用 `mail_daily_schedule.timezone`（回退 `'Asia/Shanghai'`）；要求 `report_hash` 采用合规 RFC 8785 JCS 并排除易变字段；给出夏令时安全补跑判定式与确定性 `run_id` / `batch_seq` 分配规则。

## 4. 第五轮隔离上下文确认审查与最终验证（2026-12-25）

使用两个全新的隔离上下文 Goldfish 审查代理对修复后的 `08` 与 `10` 执行五维确认审查：

- **`08-v1-implementation-contract.md`**：**`MAJOR_COUNT: 0`**（维度 2/3/4 `✅ PASS`，维度 1/5 `🟡 MINOR`，无阻塞实现或数据/安全缺陷）。
- **`10-native-daily-briefing.md`**：**`MAJOR_COUNT: 0`**（维度 2/3/4 `✅ PASS`，维度 1/5 `🟡 MINOR`，无阻塞实现或数据/安全缺陷）。
- **已记录的非阻塞 `MINOR` / 加固建议（供 M1 编码阶段直接吸收）**：
  - `08`：`POST /send-jobs/:id/resolve` 显式列清 `dismiss` 目标态与部分唯一索引关系；`POST /drafts/:id/send` 命中部分唯一索引时的重复请求返回码；`mail_send_job` 可选增加 `CHECK((manual_resolution IS NULL) = (resolved_at IS NULL))`；OAB 内存缓冲行/字节上限；排序缓存读前捕获 `dataEpoch`。
  - `10`：增量游标查询显式加 `AND mode = 'incremental'`；`ON CONFLICT(run_id)` 显式注明不覆盖 `batch_seq` / `report_date`；`run_id` 哈希拼接加入固定分隔符；`raw_headers_whitelist_json` 键名统一小写归一化。

### 自动化验证结果
- **`git diff --check -- docs/design/ docs/engineering/reviews/egm-1225-xiaoyuan-mail-five-stage-review.md`**：通过（exit `0`）。
- **内存 SQLite DDL 与约束验证（`node:sqlite`）**：`ALL_SQLITE_CHECKS_PASSED`（`foreign_keys: 1`，**19 张表**，**6 个索引**）；实测确认 `draft_digest` 拒绝大写与非法十六进制、复合外键拦截跨账号插入、`failed_known` 允许同修订重试而并发 `sending` 被唯一索引拒绝、`mail_daily_report_email` 拦截跨账号关联、`time_of_day` 拒绝 `'24:00'` 和 `'08:60'`。
- **`node scripts/check-docs.mjs .`**：排除既有的历史归档 `egm-1224` 后，`xiaoyuan-mail` 全套件、`docs/design/README.md` 与 `egm-1225` 均**零报错**（`ZERO_DOC_ERRORS_OUTSIDE_ARCHIVE`）。
- **未变外部前置阻塞**：M0 宿主 `HostCoremailSessionPort` 批准版本与受控账号实测证据；本轮仅修改设计文档与审查报告，未执行 `git commit` / `git push`。
