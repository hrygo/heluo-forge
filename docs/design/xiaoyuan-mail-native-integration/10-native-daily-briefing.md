# 模块 10：原生每日晨报与研判工作台（Stage 2）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040J |
| 文档名称 | 模块 10：原生每日晨报与研判工作台（Stage 2） |
| 版本 | V1.0.4 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 零模型确定性预处理、统一中间视图模型、SQLite 多批持久化（`mail_daily_report` + `mail_daily_report_email`）、外发承诺跨游标独立保留、WebUI 晨报抽屉（`BriefingDrawer.tsx`，已修复跨邮件关联与 `{P0,P1,P2}` 分组渲染 `#1430`）、读信页研判卡（`Reader.tsx`）与只读工具 `forge_mail_briefing` 已在 `origin/main` 完成离线实现与 `M10-01`–`M10-05` 离线回归覆盖（见 §6）；`#1408`（SQLite v8）与可复跑探针脚本（`#1429`，`scripts/probe/run-mail-m0b-probe.mjs`）已合入 `main`。`040J-Q1` 已在锁定 `0.3.0-rc.2` 及参考版 `0.4.0-rc.2`（已对齐 `CORP-DSH-PLAN-052` V1.2.0 / `#1385` 批准目标）完成本机隔离参考验证，在仓库 `.dsh-version` 切换至 `0.4.0-rc.2` 并完成全宿主回归前不标已闭合；定时实现与模型配额归属（`040J-Q2`）待确认。 |
| 模块状态 | 确定性晨报、多批持久化、跨信关联渲染与读信研判卡离线验收通过（`040J-Q1` 锁定 `0.4.0-rc.2` 基线回归与 `040J-Q2` 模型配额待闭环） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、统一数据架构[模块 9](09-sqlite-data-model.md)（`CORP-DSH-DESIGN-040I`），以及 `@heluo/forge-plugin-mail` 的 `src/domain/briefing-prep.mjs` / `src/domain/daily-view-model.mjs` / `src/ui/BriefingDrawer.tsx` 源码。

## 1. 阶段定位、双层现状与剪裁边界

### 1.1 已离线实现面 vs. 定时调度与 LLM 门禁

| 能力层 | 当前状态 | 说明 |
| --- | --- | --- |
| **零模型确定性晨报与多批持久化** | 离线实现与回归通过（细分覆盖见 §6） | 涵盖 `briefing-prep.mjs` 预处理、`daily-view-model.mjs` 纯函数视图模型、`mail_daily_report` / `mail_daily_report_email` 持久化多批快照、外发承诺跨游标独立保留、`BriefingDrawer.tsx` 抽屉（已修复 `{P0,P1,P2}` 分组与跨信关联渲染 `#1430`）、`Reader.tsx` 内嵌研判卡与只读工具 `forge_mail_briefing` |
| **原生定时调度与专属会话投递 API** | `040J-Q1` 本机参考验证已完成（脚本已随 `#1429` 入库；待 `#1385` 切换锁定 `0.4.0-rc.2` 基线回归；不标已闭合） | 已在锁定 DSH `0.3.0-rc.2` 与本机参考版 `0.4.0-rc.2` 隔离 `web` profile 验证：`ctx.inject(['schedule', 'sessionController'])` 下 `create`/`list`/`view`/`edit`/`run`/`history` 可用，支持 `timing: { kind: 'weekly' \| 'daily', ... }`（`Asia/Shanghai`）、`target: { kind: 'new_once' }` 预留复用会话与 `expectedUpdatedAt` 乐观锁更新/删除；`sdk` profile 无 `sessionController` 需优雅降级。**设计推断（非实测）**：通过投递提示词至专属会话触发只读 `forge_mail_briefing` 可复用企业 IAM 与受管模型策略，但会话内调用仍消耗企业受管模型配额（纳入 `040J-Q2`） |
| **宿主桌面通知 API** | `0.3.0-rc.2` / 参考版 `0.4.0-rc.2` 均无公开服务（优雅省略） | 两版 `app.asar` 均未提供公开 `new Notification` / `showNotification` 插件服务；不依赖私有 API，省略 OS 桌面通知 |
| **`ctx.llm` 后台受管调用** | 待确认配额（`040J-Q2`） | `dsh-llm` 在两版宿主均已存在；优先采用 `ctx.schedule` 投递专属会话调用只读 `forge_mail_briefing`，后台直调与会话内调用的模型配额归属与预算均待 `040J-Q2` 明确后再开放 |

若目标批准版本（`CORP-DSH-PLAN-052` / `#1385` 为 `0.4.0-rc.2`）锁定基线回归确认某项宿主能力不可用，对应消费面按降级策略保持关闭（保留 WebUI 晨报抽屉与对话只读工具手动触发），**绝不回退至外部 Cron、CLI 子进程或飞书/Obsidian 外部通道**。

### 1.2 保留与原生重构原则

1. **无模型确定性预处理**：在 Host 本地基于 `mail_message.ingest_seq` 完成增量窗口筛选、垃圾邮件隔离、同线索历史回溯、发件人频次统计、已回复信号匹配与正则截止日提取。
2. **统一中间视图模型（Canonical View-Model）**：通过无副作用纯函数层统一计算倒金字塔总览、信号计数、P2 隐性风险提级、6 级确定性行动排序与单行动多口径期限冲突检测，确保 **DSH 只读对话卡**与 **WebUI 晨报抽屉** 100% 同口径。
3. **DSH 原生能力闭环**：彻底剥离 Obsidian 归档（Vault、Dataview Frontmatter）、飞书推送（`lark-cli`、旧 `patrol` 管线）及外部 CLI 子进程。

## 2. DSH 原生融合架构

```text
用户手动触发（WebUI 晨报抽屉 / 只读工具） [定时任务待 #1385 切换锁定 0.4.0-rc.2 基线回归与 040J-Q2 配额确认后落地]
  ──▶ Host briefing-prep.mjs（withImmediateTransaction + ingest_seq 增量游标）
        ├─ 1. 本地确定性预处理（仅扫描 inbound + spam_state = 'clean'）
        │     └─ 空窗口直接落库 status = 'empty' 并短路
        ├─ 2. [待 040J-Q2 配额确认] ContextEgressGate ──▶ ctx.llm（结构化 JSON，可选增强）
        ├─ 3. Canonical View-Model（daily-view-model.mjs 纯函数排序/风险提级/冲突检测）
        ├─ 4. SQLite 幂等落库（mail_daily_report + mail_daily_report_email）
        └─ 5. 双原生消费面投影：
              ├─ 消费面 A：只读工具 forge_mail_briefing [定时经 ctx.schedule + sessionController 投递专属会话调用该工具；无公开 OS 桌面通知，优雅省略]
              └─ 消费面 B：WebUI 晨报抽屉（BriefingDrawer.tsx）+ 读信页研判卡（Reader.tsx）
```

- **权限与作用域边界**：晨报生成与查阅逐请求校验宿主 IAM 与当前 `account_id`，绝不跨账号读取或推送；未来定时任务仅在当前员工 IAM 会话与邮箱绑定有效时执行。
- **未来模型外发门禁（`ContextEgressGate`）**：接入后台 `ctx.llm` 后，送入模型前仅选取 `spam_state === 'clean'` 且 `direction === 'inbound'` 邮件，按优先级上限截断正文、剥离不可信 HTML 脚本与隐藏字段，不携带凭据或系统路径；模型不可用或校验失败时保留未提交游标，绝不写入伪造晨报。

## 3. 核心算法与视图模型契约

### 3.1 无模型确定性预处理（`src/domain/briefing-prep.mjs`）

1. **双模式窗口与增量游标**：
   - `incremental` 模式：按本账号上一次 `status IN ('ready', 'empty')` 晨报的 `MAX(cursor_end_seq)` 拉取 `ingest_seq > cursor_start_seq` 且 `direction = 'inbound'`、`spam_state = 'clean'` 的新增邮件；空窗口写入 `status = 'empty'` 且不推进超过已观测边界的游标。
   - `window` 模式：按 `sinceHours`（`1–168`，默认 `24`）拉取最近时间窗内 `inbound` + `clean` 邮件。
2. **上下文增强（纯本地查询，无外部请求）**：
   - **同线索历史邮件（`threadPeers`）**：按 `mail_message.thread_id` 回溯最多 `5` 封同线索历史 `clean` 邮件摘要。
   - **已回复信号（`replied`）**：扫描同时间窗内 `direction = 'outbound'` 且 `spam_state = 'clean'` 的邮件线索，标记已回复来信。
   - **发件人频次画像（`senderCount`）**：统计本账号历史 `inbound` + `clean` 来信频次。
   - **外发承诺独立保留（`outstandingCommitments`）**：直接读取未结外发承诺，**不受增量游标窗口截断**，确保已发出派单永不从晨报视野消失。
3. **Asia/Shanghai（UTC+8）截止日提取与冲突归一化（`extractDeadlineSources`）**：
   - 支持提取 `YYYY-MM-DD`、`YYYY年M月D日`、`M月D日`（跨年自动推进）及中文相对词 `明天`、`后天`、`本周五`、`月底`。
   - 对周边含 `部门要求|提前|内部截止|就紧` 语境的日期标记 `role: 'department'`，其余标记 `role: 'original'`；当同一文本同时存在 `department` 与 `original` 且出现多个不同合法日期时，归一化为共享 `role: 'deadline'`，交由 `resolveDeadlineDisplay` 显式暴露多口径期限冲突。
4. **风险与行动关键词**：以 `RISK_RE`（`逾期|超时|风险|异常|阻塞|延期|故障|紧急|失败|违规|冲突`）标记风险提示；结合 `ACTION_VERB_RE`、截止日与 `P0` 级别确定性生成行动候选。

### 3.2 统一中间视图模型（`src/domain/daily-view-model.mjs`）

所有消费面统一调用无副作用纯函数 `daily-view-model.mjs`：

- **倒金字塔信号头（`computeReportSignals`）**：输出一句话总览 `headline` 与 6 项确定性信号计数（`risk_count`、`action_create_count`、`action_relate_count`、`action_suggest_count`、`action_needs_evidence_count`、`gap_count`）。
- **P2 隐性风险提级（`extractPromotedP2Risks`）**：当 `level === 'P2'` 且 `risk` 非空时标记 `promoted_from_p2: true` 并置顶至「优先跟进」区（排在 P0/P1 之后）；仍保留在 `P2` 分组中且 `counts.p2` 不重复计数。
- **6 级确定性行动排序（`sortDailyActions`）**：
  1. `level`：`P0 (0) < P1 (1) < P2 (2)`（未知兜底 `9`）。
  2. `disposition`：`create (0) < relate (1) < suggest (2) < needs_evidence (3)`（未知兜底 `9`）。
  3. `priority`：`high (0) < normal/medium (1) < low (2)`（未知兜底 `9`）。
  4. `deadline`：仅接受真实日历合法的 `YYYY-MM-DD` 升序排列，缺省或非法值恒定置后（nulls-last）。
  5. `mail_index` 升序（缺省置后）。
  6. 原始数组下标 `index` 升序（稳定兜底）。
- **单行动期限冲突检测（`resolveDeadlineDisplay`）**：限定在单条 `action.deadline_sources` 内按 `(role, applies_to)` 分组检测；同组存在多个不同合法日期时标注冲突提示。
- **邮件组内排序（`attentionRank`）**：按 `0`（含非空 `risk`）→ `1`（含非空 `evidence_gaps` 或 `action_state === 'unknown'`）→ `2`（常规）升序，同级按 `mail_index` 升序。
- **跨信关联归一化（`normalizeConnections`）**：按同 `thread_id`（`≥ 2` 封）汇总关联主题、说明与邮件序号并去重升序，过滤空条目。

## 4. 双原生消费面设计

### 4.1 消费面 A：对话只读工具与计划中的定时专属会话调用

- **当前已实现**：通过只读工具 `forge_mail_briefing`（[模块 7](07-native-tools-and-agent-skills.md)）向对话返回结构化摘要与 `presentationMeta.kind = 'mail-briefing'`（包含 `headline`、`emptyWindow`、`persistedRunId`、`batchSeq`、`counts`、`signals`、`promotedRiskCount` 与前 `5` 项 `topActions`）；不传 `sinceHours` 时优先读取最新持久化批次；空窗口文案为「本窗口无新增正常邮件」（`src/domain/daily-view-model.mjs:132`）。
- **计划增量（排在 `#1385` 切换锁定 `0.4.0-rc.2` 基线回归与 `040J-Q2` 配额确认后）**：经 `ctx.schedule` + `sessionController`（`target: { kind: 'new_once' }`）定时向专属会话投递触发指令，调用只读 `forge_mail_briefing` 生成结构化晨报卡片；同日后续续跑批次（`batch_seq > 1`）标注 `（第 N 批）`。OS 桌面通知在当前锁定及参考版宿主中均无公开插件服务，**统一优雅省略**。

### 4.2 消费面 B：WebUI 晨报抽屉与读信页研判卡（TSX 组件）

遵循[模块 1](01-dsh-shell-tokens-and-navigation.md) 与[模块 8 §4.1](08-v1-implementation-contract.md#41-前端工程形态原生-dsh-插件-tsx-多文件源码-esbuild-单文件产物) 的 `.tsx` + `.css` 模块化工程形态：

1. **晨报工作台抽屉（`src/ui/BriefingDrawer.tsx`）**：支持手动生成增量晨报、按日期与 `batch_seq` 切换历史快照（查阅历史时显式提示归档快照，不伪装「今日最新」）、展示倒金字塔信号头、P2 风险提级、行动清单、按 `P0`/`P1`/`P2` 优先级分组与跨邮件线索关联（经 `normalizeBriefingGroups` / `normalizeBriefingConnections` 归一化，纯文本节点安全渲染并支持原邮件跳转，`#1430`）以及未结外发承诺，并支持一键转入待办或查看原信。
2. **读信页内嵌「晨报研判」卡（`src/ui/Reader.tsx`）**：打开已纳入晨报分析的 `clean` 邮件时展示只读研判卡（`level`、核心要点、风险提示、证据缺口、截止日与「查看完整晨报」跳转），仅读取本地持久化结果，不触发模型调用。
3. **定时设置面板（已离线实现，实机配额待确认）**：`BriefingScheduleCard.tsx` 与 `src/domain/briefing-schedule.mjs` 已基于 `ctx.schedule` 真实语义实现（持久化 `mail_daily_schedule.schedule_id` 至 SQLite v12、分页枚举与标题+只读提示词双匹配迁移、读取 `lastDelivery`/`history.records` 与 `executionActive`，并将“已投递至会话”与“模型执行完成”严格区分）；当宿主未注入 `ctx.schedule` 时诚实降级并隐藏假保存按钮。`040J-Q1` 真实桌面宿主联调与 `040J-Q2` 配额确认仍保持未决。

## 5. Host API 与 SQLite 增量表

### 5.1 Host API（`/mail/v1/*`，逐请求校验 IAM 与 `account_id`）

| Method & path | 实现状态 | 请求 / 响应关键字段 | 约束 |
| --- | --- | --- | --- |
| `GET /briefing-preview?sinceHours=` | 已实现 | → 实时确定性视图模型 | 零 LLM 调用、`sinceHours` 限 `1–168` |
| `GET /briefings?limit=` | 已实现 | → `{ items: [{ runId, reportDate, batchSeq, status, cursorStartSeq, cursorEndSeq, headline, counts, createdAt }] }` | 按日期与批次倒序，`limit` 限 `1–100` |
| `POST /briefings/run` | 已实现 | `{ mode?: "incremental\|window", sinceHours? }` → 持久化晨报完整视图 | 单写事务幂等分配同日 `batch_seq`；写 `briefing.run` 零正文审计 |
| `GET /briefings/:runId` | 已实现 | → 完整持久化晨报视图 | 仅限当前 `account_id`，不存在返 `404` |
| `GET /messages/:id/briefing-insight` | 已实现 | → `{ available, runId?, reportDate?, batchSeq?, level?, hasRisk?, hasGap?, summary?, risk?, evidenceGaps?, deadlines? }` | 仅限 `clean` 邮件；纯本地只读 |
| `GET /briefing/schedule` | 已实现（离线与隔离宿主已验） | → `{ supported, task: { id, active, status, executionActive, kind, time, timeZone, weekdays, targetSessionId, updatedAt, lastDelivery, lastDeliveredAt } \| null }` | `ctx.schedule` 缺失返回 `{ supported: false, task: null }`；按 SQLite `mail_daily_schedule.schedule_id` 精确读取 |
| `PUT /briefing/schedule` | 已实现（离线与隔离宿主已验） | `{ kind, time, weekdays?, active, timeZone? }` → 更新后计划快照 | 只读提示词、`target: { kind: 'new_once' }`、创建后持久化 `schedule_id`；`schedule_conflict` 映射 `STALE_REVISION` |
| `POST /briefing/schedule/run` | 已实现（离线与隔离宿主已验） | `{}` → `{ ok, id, runAt }` | 仅触发已核实归属的 `schedule_id`；写 `briefing.schedule.run` 零正文审计 |
| `DELETE /briefing/schedule` | 已实现（离线与隔离宿主已验） | `{}` → `{ supported, deleted }` | 仅删除已核实归属的 `schedule_id` 并清理本地映射行；写 `briefing.schedule.delete` 零正文审计 |

### 5.2 SQLite Stage 2 增量表（`STRICT`，追加至统一业务库）

与[模块 8 §6](08-v1-implementation-contract.md#6-sqlite-stage-1-核心-schemanodesqlite-全量-strict) 一致，所有外键统一使用 `ON DELETE RESTRICT`，时间戳统一使用 ISO-8601 UTC `TEXT`。当前 `origin/main` 统一业务库已落地 `mail_daily_report` 与 `mail_daily_report_email`；`mail_daily_schedule` 预留排在 `#1408` SQLite v8 合入后增量建表启用：

```sql
CREATE TABLE mail_daily_report (
  run_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  report_date TEXT NOT NULL,
  batch_seq INTEGER NOT NULL CHECK(batch_seq >= 1),
  status TEXT NOT NULL CHECK(status IN ('ready', 'empty', 'failed')),
  cursor_start_seq INTEGER CHECK(cursor_start_seq IS NULL OR cursor_start_seq >= 0),
  cursor_end_seq INTEGER CHECK(cursor_end_seq IS NULL OR cursor_end_seq >= 0),
  report_hash TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  counts_json TEXT NOT NULL CHECK(json_valid(counts_json) = 1),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json) = 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, run_id),
  UNIQUE(account_id, report_date, batch_seq)
) STRICT;

CREATE TABLE mail_daily_report_email (
  run_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('P0', 'P1', 'P2')),
  has_risk INTEGER NOT NULL DEFAULT 0 CHECK(has_risk IN (0, 1)),
  has_gap INTEGER NOT NULL DEFAULT 0 CHECK(has_gap IN (0, 1)),
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json) = 1),
  PRIMARY KEY(account_id, run_id, message_id),
  FOREIGN KEY(account_id, run_id) REFERENCES mail_daily_report(account_id, run_id) ON DELETE RESTRICT,
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

-- 已于 SQLite v12 建表启用（仅持久化已核实归属的宿主 schedule_id，不复制宿主任务内容作为真源）
CREATE TABLE mail_daily_schedule (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
  cadence TEXT NOT NULL DEFAULT 'weekdays' CHECK(cadence IN ('daily', 'weekdays')),
  time_of_day TEXT NOT NULL DEFAULT '08:30',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  notify_chat INTEGER NOT NULL DEFAULT 1 CHECK(notify_chat IN (0, 1)),
  dsh_schedule_id TEXT,
  last_run_at TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_mail_daily_report_acct_date
  ON mail_daily_report(account_id, report_date DESC, batch_seq DESC);
CREATE INDEX idx_mail_daily_report_email_msg
  ON mail_daily_report_email(account_id, message_id);
```

- **幂等与完整性**：`report_hash` 记录快照 JSON 的 SHA-256 摘要；仅单写事务提交成功后推进 `cursor_end_seq`，避免中途异常漏信。
- **零正文审计**：晨报生成事件写入 `mail_audit_event`（`action: 'briefing.run'`），仅记操作结果与邮件计数，零正文、零主题、零邮箱地址。

## 6. Stage 2 验收矩阵

| 门禁 ID | 验证项 | 可判定通过标准 | 当前状态 |
| --- | --- | --- | --- |
| `M10-01` | 垃圾隔离与空窗口短路 | `spam_state IN ('spam', 'unknown')` 邮件绝不进入晨报；空窗口写入 `status = 'empty'` 且零模型调用 | 离线单测通过（含 `spam` 与 `unknown` 夹具及空窗口短路） |
| `M10-02` | 视图模型纯函数与排序确定性 | 覆盖 P2 隐性风险提级（不重计 `counts.p2`）、6 级行动排序（含 `normal/medium` 与非法日期 nulls-last）、多口径期限冲突归一化与 `attentionRank` | 离线单测通过（含 `attentionRank` 与分组序断言） |
| `M10-03` | 双消费面同口径与承诺独立留存 | `forge_mail_briefing` 与 `GET /briefings/:runId` 共享同一 `signals` 与排序；历史快照显式提示；`outstandingCommitments` 不受游标截断 | 离线单测与路由集成通过（含 `/briefings*` 与工具同口径及历史横幅断言） |
| `M10-04` | 多批续跑与幂等落库 | 同日连续触发递增 `batch_seq` 不覆盖旧批；跨账号访问零命中；事务异常不推进游标 | 离线单测通过（含 SQLite 触发器故障注入回滚断言） |
| `M10-05` | 读信页研判卡与定时集成 | `GET /messages/:id/briefing-insight` 纯本地只读；定时调度同步 DSH 句柄并在 IAM 失效时静默跳过 | 研判卡与跨信关联渲染（`#1430`）离线通过；定时集成待 `040J-Q1` 锁定 `0.4.0-rc.2` 基线回归与 `040J-Q2` 确认后落地 |
| `M10-06` | 外部通道零残留与零正文审计 | 源码与产物零 Obsidian/飞书/旧 CLI 依赖；`mail_audit_event` 零正文、零主题、零邮箱地址 | 离线单测通过 |

## 7. 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040J-Q1` | 在 `CORP-DSH-PLAN-052` V1.2.0 / `#1385` 批准目标 `0.4.0-rc.2` 切换为锁定 `.dsh-version` 时完成 `ctx.inject(['schedule', 'sessionController'])` 全宿主回归；可复跑探针脚本 `scripts/probe/run-mail-m0b-probe.mjs` 已随 `#1429` 入库（锁定 `0.3.0-rc.2` 与参考版 `0.4.0-rc.2` 已完成本机参考验证，两版均无公开 OS 桌面通知服务） | 小原 Work 宿主平台组 | 定时晨报实现合并前 |
| `040J-Q2` | 定时专属会话调用 `forge_mail_briefing` 与未来后台直调 `ctx.llm` 时的企业受管模型配额归属与单次 token 预算上限 | 网关与模型治理组 | 启用定时会话模型调用或后台直调 LLM 研判前 |
