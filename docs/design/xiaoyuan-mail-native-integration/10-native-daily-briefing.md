# 模块 10：原生每日晨报与研判工作台（Stage 2）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040J |
| 文档名称 | 模块 10：原生每日晨报与研判工作台（Stage 2） |
| 版本 | V0.9.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 归属 Stage 2（V1.x）规划草案，依赖 Stage 1（[模块 8](08-v1-implementation-contract.md)）完成及 **M0-B 宿主能力探针**核验通过后方可升评审稿并建包。 |
| 模块状态 | 规划 |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、统一数据架构[模块 9](09-sqlite-data-model.md)（`CORP-DSH-DESIGN-040I`），以及上游 Zy-Mail `v2.0.11` 每日晨报算法与视图模型。

## 1. 阶段定位、立项前置门禁与剪裁边界

### 1.1 M0-B 宿主能力探针（升评审稿前置门禁）

本模块依托 Stage 1 已落盘的 `mail_message`（含 `ingest_seq` 与 `thread_id`）及 `spam_state` 权威，在进入 Stage 2 实施前必须完成 **M0-B 宿主能力探针**，在锁定 `.dsh-version` 实机核验以下四项宿主公开接口：

1. **原生定时调度 API**：确认宿主定时任务注册、修改、取消、时区解析及休眠唤醒补跑/跳过语义。
2. **主对话推送 API**：确认插件后台向当前员工主对话投递结构化 Markdown 晨报消息的公开契约与权限边界。
3. **宿主桌面通知 API**：确认非侵入式桌面通知发送与点击跳转 `forge-mail` 面板并打开指定 `runId` 抽屉的公开契约。
4. **`ctx.llm` 受管调用 API**：确认后台定时上下文下调用宿主受管模型（含结构化 JSON 输出、超时取消与令牌/配额隔离）的公开契约。

若 M0-B 探针确认某项宿主能力暂不可用，对应消费面按降级策略关闭（如无主对话推送时保留 WebUI 晨报抽屉手动触发），绝不回退至外部 Cron、CLI 子进程或飞书/Obsidian 外部通道。

### 1.2 保留与原生重构

1. **无模型确定性预处理**：在 Host 本地基于 `mail_message.ingest_seq` 完成增量窗口筛选、垃圾邮件隔离、同线索历史回溯、发件人频次统计、已回复信号匹配与正则截止日提取。
2. **统一中间视图模型（Canonical View-Model）**：通过无副作用纯函数层统一计算倒金字塔总览、信号计数、P2 隐性风险提级、6 级确定性行动排序与单行动多口径期限冲突检测，确保 **DSH 主对话**与 **WebUI 晨报抽屉** 100% 同口径。
3. **DSH 原生能力闭环**：全面剥离 Obsidian 归档（`obsidian-writer.js`、Vault、Dataview Frontmatter、双份模板守卫）、飞书推送（`feishu-card.json`、`lark-cli`、24 KB 裁剪循环、`patrol` 旧管线）及外部 CLI 子进程。

## 2. DSH 原生融合架构

```text
DSH 原生定时任务 / 用户手动触发（主对话或 WebUI）
  ──▶ Host BriefingCoordinator（单账号单在途锁 + ingest_seq 增量游标）
        ├─ 1. 本地确定性预处理（briefing-prep.mjs，仅扫描 spam_state = 'clean'）
        │     └─ 空窗口直接短路（不调用 ctx.llm，记录空窗口快照）
        ├─ 2. ContextEgressGate（正文预算裁切 + 零凭据校验）──▶ ctx.llm（结构化 JSON）
        ├─ 3. Canonical View-Model（daily-view-model.mjs，纯函数排序/风险提级/冲突检测）
        ├─ 4. SQLite 幂等落库（mail_daily_report + mail_daily_report_email）
        └─ 5. 双原生消费面同步投影：
              ├─ 消费面 A：DSH 主对话晨报消息 + 宿主桌面通知（点击直达面板）
              └─ 消费面 B：WebUI 晨报工作台抽屉（DailyBriefingDrawer.tsx）+ 读信页研判卡（Reader.tsx）
```

- **权限与作用域边界**：晨报生成与查阅逐请求校验宿主 IAM 与当前 `account_id`，绝不跨账号读取或推送；定时任务仅在当前员工 IAM 会话与邮箱绑定 `active = 1` 时执行，会话失效静默跳过并记录审计错误码。
- **模型外发门禁（`ContextEgressGate`）**：送入 `ctx.llm` 前仅选取 `spam_state = 'clean'` 且 `direction = 'inbound'` 邮件，按优先级上限截断正文（单封 `P0 ≤ 4000` 字、`P1 ≤ 2000` 字、`P2 ≤ 500` 字），剥离不可信 HTML 脚本与隐藏字段，不携带凭据或系统路径；模型不可用或结构化校验失败时保留未提交游标，绝不写入伪造晨报。

## 3. 核心算法与视图模型契约

### 3.1 无模型确定性预处理（`briefing-prep.mjs`）

在调用 `ctx.llm` 之前，Host 从 Stage 1 `mail_message` 确定性构造输入包 `briefing-v2`：

1. **增量游标窗口**：按本账号上一次 `status IN ('ready', 'empty')` 晨报的 `cursor_end_seq`（对应 `mail_message.ingest_seq`）拉取 `(cursor_start_seq, cursor_end_seq]` 区间内 `direction = 'inbound'` 且 `spam_state = 'clean'` 的邮件；若区间内邮件数为 `0`，立即短路完成并跳过模型调用。
2. **上下文增强（纯本地查询，无外部请求）**：
   - **同线索历史邮件（`thread_peers`）**：按 `mail_message.thread_id` 回溯最多 5 封同线索历史来信摘要。
   - **已回复信号（`reply_signals`）**：扫描同时间窗内 `direction = 'outbound'` 且 `spam_state = 'clean'` 邮件，标记用户已回复的来信。
   - **发件人频次画像**：复用本地历史交互统计，辅助识别高频协作者与偶发通知。
   - **正则截止日预提取（`extractDeadlines`）**：提取正文显式日期候选，降低模型漏提或幻觉日期的概率。

### 3.2 结构化研判输出与统一中间视图模型（`daily-view-model.mjs`）

模型按固定 JSON Schema（`summary`、`counts`、`messages[]`、`actions[]`、`connections[]`）输出研判结果后，全部消费面统一调用纯函数 `daily-view-model.mjs`（不原地修改输入）：

- **倒金字塔信号头（`computeReportSignals`）**：输出一句话总览 `headline` 与 6 项确定性信号计数（`risk_count`、`action_create_count`、`action_relate_count`、`action_suggest_count`、`action_needs_evidence_count`、`gap_count`）。
- **P2 隐性风险提级（`extractPromotedP2Risks`）**：当且仅当 `level === 'P2'` 且 `risk` 非空时标记 `promoted_from_p2: true` 并置顶至「优先跟进」区（排在 P0/P1 之后）；仍保留在 `P2` 分组中且 `counts.p2` 不重复计数。
- **6 级确定性行动排序（`sortDailyActions`）**：
  1. `level`：`P0 (0) < P1 (1) < P2 (2)`（未知兜底 `9`）。
  2. `disposition`：`create (0) < relate (1) < suggest (2) < needs_evidence (3)`（未知兜底 `9`）。
  3. `priority`：`high (0) < normal/medium (1) < low (2)`（未知兜底 `9`）。
  4. `deadline`：仅接受真实日历合法的 `YYYY-MM-DD` 升序排列，缺省或非法值恒定置后（nulls-last）。
  5. `mail_index` 升序（缺省置后）。
  6. 原始数组下标 `index` 升序（稳定兜底）。
- **单行动期限冲突检测（`resolveDeadlineDisplay`）**：严格限定在单条 `action.deadline_sources` 内按 `(role, applies_to)` 分组检测；同组存在多个不同合法日期时标注冲突提示。
- **邮件组内排序（`attentionRank`）**：按 `0`（含非空 `risk`）→ `1`（含非空 `evidence_gaps` 或 `action_state === 'unknown'`）→ `2`（常规）升序，同级按 `mail_index` 升序。
- **跨信关联归一化（`normalizeConnections`）**：提取关联主题、说明与邮件序号并去重升序，过滤空条目。

## 4. 双原生消费面设计

### 4.1 消费面 A：DSH 主对话晨报消息与宿主通知

定时任务完成或用户触发晨报后，Host 经 DSH 主对话通道投递倒金字塔结构化 Markdown（省略为空的小节）并发送非侵入式桌面通知：

- **非空窗口**：一句话总览与信号行 → 「优先跟进（含 P2 风险提级）」→ 「行动与待核实」→ 「其余重点与跨信关联」→ 「低优邮件归纳（P2 折叠）」→ 底部提供直达面板「打开晨报工作台」入口。
- **空窗口**：明确输出「本窗口无新增正常邮件，未调用模型」。
- **同日多批**：当日第 1 批省略批次号；后续续跑批次（`batch_seq > 1`）显式标注 `（第 N 批）`。

### 4.2 消费面 B：WebUI 晨报抽屉与读信页研判卡（TSX 组件）

遵循[模块 1](01-dsh-shell-tokens-and-navigation.md) 与[模块 8 §4.1](08-v1-implementation-contract.md#41-前端工程形态原生-dsh-插件-tsx-多文件源码-esbuild-单文件产物) 的 `.tsx` + `.css` 模块化工程形态：

1. **晨报工作台抽屉（`src/ui/DailyBriefingDrawer.tsx`）**：支持历史晨报下拉切换（按日期与 `batch_seq`）与定时设置切换；查阅历史快照时顶部展示归档提示条，绝不伪装「今日最新」。后端水合时先绑定原始 `action.index` 再排序。Stage 3 待办域上线前行动卡提供「查看原邮件」与「复制行动摘要」只读动作；Stage 3 上线后对接一键转待办。
2. **读信页内嵌「晨报研判」卡（`src/ui/Reader.tsx` 扩展）**：打开已纳入晨报分析的邮件时，在阅读区头部下方展示可折叠研判卡（`level`、核心要点、风险提示、证据缺口与「查看完整晨报」跳转），仅读取本地持久化结果，不触发实时模型调用。
3. **DSH 原生定时设置面板（`src/ui/BriefingSchedulePanel.tsx`）**：配置启用开关、工作日/每日重复、执行时间、本地时区与主对话推送开关。

## 5. Host API 与 SQLite 增量表

### 5.1 Host API（`/mail/v1/briefings*`，逐请求校验 IAM 与 `account_id`）

| Method & path | 请求 / 响应关键字段 | 约束 |
| --- | --- | --- |
| `GET /briefings?limit=&cursor=` | → `{items:[{runId,reportDate,batchSeq,status,counts,signals,headline,createdAt}],nextCursor}` | 仅返回当前账号晨报列表，按日期与批次倒序 |
| `GET /briefings/:runId` | → `{runId,reportDate,batchSeq,headline,counts,signals,promotedP2Risks,actions,groups,connections,emptyWindow}` | 经 `daily-view-model.mjs` 水合排序返回；先绑原始 `action.index` 再排序 |
| `POST /briefings/run` | `{mode?:"incremental\|window",sinceAt?}` → `{runId,status,batchSeq,emptyWindow}` | 手动触发一次晨报；每账号单在途；空窗口直接短路 |
| `GET /messages/:id/briefing-insight` | → `{available,runId?,reportDate?,level?,summary?,risk?,evidenceGaps?}` | 只读查询某封邮件最近一次晨报研判 |
| `GET /briefings/schedule` | → `{enabled,cadence,timeOfDay,timezone,notifyChat,lastRunAt?,nextRunAt?}` | 读取当前账号在 DSH 原生调度器中的晨报计划 |
| `PUT /briefings/schedule` | `{enabled,cadence,timeOfDay,timezone,notifyChat}` → 更新后计划快照 | 校验时区与时间格式后同步 DSH 原生定时任务；写零正文审计 |

### 5.2 SQLite Stage 2 增量表（`STRICT`，追加至统一业务库）

与[模块 8 §6](08-v1-implementation-contract.md#6-sqlite-stage-1-核心-schemanodesqlite-全量-strict) 一致，所有外键统一使用 `ON DELETE RESTRICT`（纳入逆拓扑数据清理序），时间戳统一使用 ISO-8601 UTC `TEXT`：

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

- **幂等与崩溃恢复**：同一 `run_id` 重试采用 `ON CONFLICT(run_id) DO UPDATE` 幂等落库；仅落库成功后推进 `cursor_end_seq`，避免中途崩溃漏信。
- **零正文审计**：晨报生成、定时变更与失败事件均写入 `mail_audit_event`，仅记 `run_id`、结果码、邮件计数与耗时。

## 6. Stage 2 验收矩阵（待建包后执行）

| 门禁 ID | 验证项 | 可判定通过标准 |
| --- | --- | --- |
| `M10-01` | 垃圾隔离与空窗口短路 | `spam_state IN ('spam', 'unknown')` 邮件绝不进入 `briefing-v2` 与 `ctx.llm`；空窗口返回 `status = 'empty'` 且 `ctx.llm` 调用次数为 `0` |
| `M10-02` | 视图模型纯函数与排序确定性 | 覆盖 P2 隐性风险提级（不重计 `counts.p2`）、6 级行动排序（含 `normal/medium` 与非法日期 nulls-last）、单行动期限冲突检测、跨信关联过滤与 `attentionRank` |
| `M10-03` | 双消费面同口径与下标稳定 | DSH 主对话投影与 `GET /briefings/:runId` 共享同一 `signals` 与排序；水合排序后 `action.index` 保持原下标，历史快照显式提示且不伪装「今日最新」 |
| `M10-04` | 多批续跑与幂等落库 | 同日连续触发递增 `batch_seq` 且不覆盖旧批；同 `run_id` 崩溃重试幂等且不推进未成功 `ingest_seq` 游标；跨账号访问返回零命中 |
| `M10-05` | 读信页研判卡与定时集成 | `GET /messages/:id/briefing-insight` 准确返回最近研判且不触发模型调用；定时配置变更同步 DSH 调度句柄并在 IAM 失效时静默跳过 |
| `M10-06` | 外部通道零残留与零正文审计 | 源码与产物零 Obsidian/飞书/旧 CLI 依赖；`mail_audit_event` 零正文、零主题、零邮箱地址 |

## 7. 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040J-Q1` | M0-B 探针：锁定 `.dsh-version` 下宿主定时调度、主对话推送、宿主桌面通知与 `ctx.llm` 后台调用的公开 API 契约 | 小原 Work 宿主平台组 | Stage 2 升评审稿前 |
| `040J-Q2` | 后台定时触发 `ctx.llm` 时的企业模型配额归属与单次 token 预算上限 | 网关与模型治理组 | Stage 2 建包前 |
