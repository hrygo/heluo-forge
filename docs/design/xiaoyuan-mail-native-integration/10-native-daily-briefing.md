# 模块 10：原生每日晨报与研判工作台

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040J |
| 文档名称 | 模块 10：原生每日晨报与研判工作台 |
| 版本 | V1.0.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 独立原生增强模块（依赖 V1.0 基础邮件闭环[模块 8](08-v1-implementation-contract.md)）；当前无 `@heluo/forge-plugin-mail` 实现包与测试执行结果，本文为独立立项与实施设计，不改变 V1.0 最小闭环准出范围。 |
| 模块状态 | 独立增强模块：规划（依赖 V1.0 基线，可独立排期与验收） |

> **文档关系**：所属主设计[小原邮件 DSH 原生集成方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）；V1.0 基础收发闭环与持久化契约以[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。本模块完整吸收 Zy-Mail 每日晨报的核心算法与研判体验，彻底剥离 Obsidian 与飞书外部通道，深度融合小原 Work（DSH）原生定时任务、主对话、`ctx.llm` 与插件 WebUI。

## 1. 设计定位与剪裁边界

### 1.1 保留与原生重构

本模块将 Zy-Mail 经过现网验证的每日晨报体系沉淀为 `@heluo/forge-plugin-mail` 的独立增强能力，解决“晨间高密度来信快速分诊、隐性风险提级与待办行动收口”三个问题：

1. **无模型确定性预处理**：在 Host 本地完成增量窗口筛选、垃圾邮件隔离、同线索历史回溯、发件人频次统计、已回复信号匹配与正则截止日提取，避免模型漏看上下文或误读垃圾邮件。
2. **统一中间视图模型（Canonical View-Model）**：通过无副作用纯函数层统一计算倒金字塔总览、信号计数、P2 隐性风险提级、6 级确定性行动排序与多口径期限冲突检测，确保 **DSH 主对话**与 **WebUI 晨报抽屉**两套消费面 100% 同口径。
3. **DSH 原生能力闭环**：用 DSH 原生定时调度替代外部 Cron/CLI 引导；用 `ctx.llm` + 统一外发门禁替代外部 Agent 子进程；用 DSH 主对话推送、宿主通知与读信页「晨报研判」内嵌卡承接全链路触达。

### 1.2 明确摒弃（不迁移、不兼容）

- **彻底砍掉 Obsidian 归档通道**：不迁入 `obsidian-writer.js`、Obsidian Vault 路径配置、Dataview Frontmatter、Tasks 插件复选框渲染以及 `templates/email-digest*.md` 双份模板同步守卫。
- **彻底砍掉飞书推送通道**：不迁入 `feishu-card.json`（Card JSON 2.0）、`lark-cli` 推送、`24 KB` 飞书卡片字节裁剪循环、`sent_unverified` 飞书送达态以及 `patrol` 旧巡逻管线。
- **彻底砍掉外部 CLI 子进程编排**：不通过 `child_process` 调用旧 `zy-mail` CLI，不写入临时磁盘交接目录，不引入独立外部调度器。

## 2. DSH 原生融合架构

```text
DSH 原生定时任务 / 用户手动触发（主对话或 WebUI）
  ──▶ Host BriefingCoordinator（单账号单在途锁 + 游标窗口）
        ├─ 1. 本地确定性预处理（briefing-prep.mjs，仅扫描 spam_state = 'clean'）
        │     └─ 空窗口直接短路（不调用 ctx.llm，记录空窗口快照）
        ├─ 2. ContextEgressGate（正文预算裁切 + 零凭据校验）──▶ ctx.llm（结构化 JSON 输出）
        ├─ 3. Canonical View-Model（daily-view-model.mjs，纯函数排序/风险提级/冲突检测）
        ├─ 4. SQLite 幂等落库（mail_daily_report + mail_daily_report_email）
        └─ 5. 双原生消费面同步投影：
              ├─ 消费面 A：DSH 主对话晨报消息 + 宿主桌面通知（点击直达面板）
              └─ 消费面 B：WebUI 晨报工作台抽屉（DailyBriefingDrawer）+ 读信页「晨报研判」卡
```

- **权限与作用域边界**：晨报生成与查阅逐请求校验宿主 IAM 与当前 `account_id`，绝不跨账号读取或推送；定时任务仅在当前员工 IAM 会话与邮箱绑定有效时执行，会话失效时静默跳过并记录错误码，不弹窗抢焦点，也不以旧缓存伪造新晨报。
- **模型外发门禁与 Rule of Two 隔离（`ContextEgressGate`）**：遵循 Meta Agents Rule of Two 与双 LLM 隔离原则，无人值守晨报任务同时接触不可信外部邮件 `[A]` 与私人收件箱 `[B]`，因此**严禁挂载任何外发/写状态工具 `[C]`**（纯结构化提取，零工具权限）。送入 `ctx.llm`（企业私有模型）前，Host 仅选取 `spam_state = 'clean'` 且 `direction = 'inbound'` 的邮件，并对**所有**不可信字段（`subject`、发件人显示名、正文、`thread_peers` 摘要与引用区）统一剥离不可信 HTML 脚本与不可见 Unicode/Bidi 控制字符（`U+E0000–E007F`、`U+E0100–E01EF`、`U+FE00–FE0F`、`U+FEFF`、`U+00AD`、`U+034F`、`U+200B–200F`、`U+202A–202E`、`U+2060`、`U+2066–2069` 及除 `\n`/`\t` 外的 C0/C1 控制符）。入模型前按确定性预分档规则（直达 `To` 且非例行主题取 `4000` 字，其余默认 `2000` 字，独立于模型输出的 `P0/P1/P2`）截断正文；模型输出经严格 JSON Schema 校验失败则保留未提交游标，绝不写入伪造晨报或将外部邮件文本写入长期记忆/系统提示。企业私有模型**允许**按业务需要传入 `mail_oab_contact`（含 `mobile` 与 `raw_oab_json`），但仍**严禁**携带会话 Cookie、令牌或系统路径。
- **输出通道净化**：DSH 主对话晨报消息与 `Reader.jsx` 内嵌研判卡渲染模型生成的 `headline`/`summary`/`risk`/`evidenceGaps` 时，严格按纯文本或受限安全子集渲染（禁原始 HTML、禁外部 Markdown 图片防零点击外泄、链接仅允许 `http(s)://` 且不自动预取）。
- **单飞锁租约**：`BriefingCoordinator` 按 `account_id` 维护带 TTL 租约的单在途锁（进程重启自动释放），并发手动触发返回 `409 Conflict`（`code: "BRIEFING_IN_FLIGHT"`）。

## 3. 核心算法与视图模型契约

### 3.1 无模型确定性预处理（`briefing-prep.mjs`）

在调用 `ctx.llm` 之前，Host 从本地 SQLite（模块 8 `mail_message`）确定性构造结构化输入包 `briefing-v2`：

1. **增量游标窗口**：从本账号上一次 `status = 'ready'` 的已提交晨报读取 `cursor_end`（`failed`/`empty` 绝不推进游标），拉取 `(start_exclusive, end_inclusive]` 并附重叠回溯去重（排除已写入 `status = 'ready'` 的 `mail_daily_report_email.message_id`，防止晚到同步或垃圾状态晚改判漏信）的 `direction = 'inbound'` 且 `spam_state = 'clean'` 邮件；若候选数为 `0`，立即短路完成并跳过模型调用。
2. **上下文增强（纯本地查询，无外部请求）**：
   - **同线索历史邮件（`thread_peers`）**：从模块 8 `mail_message.raw_headers_whitelist_json` 提取 `In-Reply-To` / `References` / `Message-ID`（不使用不存在的 `thread_id` 列），限定回溯近 `30` 天内最多 5 封同线索历史来信摘要，防止全表扫描与孤立误判。
   - **已回复信号（`reply_signals`）**：扫描同时间窗内 `direction = 'outbound'` 邮件，标记用户已回复的来信，避免晨报重复催办已完成事项。
   - **发件人频次画像**：复用本地历史交互统计，辅助模型识别高频协作者与偶发通知。
   - **正则截止日预提取（`extractDeadlines`）**：在进入模型前提取正文中的显式日期候选，降低模型漏提或幻觉日期的概率。

### 3.2 结构化研判输出与统一中间视图模型（`daily-view-model.mjs`）

模型按固定 JSON Schema（沿用 `agent-analysis-v2` 核心字段：`summary`、`counts`、`messages[]`、`actions[]`、`connections[]`）输出研判结果后，全部消费面统一调用纯函数模块 `daily-view-model.mjs`（不原地修改输入对象）完成以下归一化与排序：

- **倒金字塔信号头（`computeReportSignals`）**：输出一句话总览 `headline` 与 6 项确定性信号计数：`risk_count`（含非空 `risk` 的邮件数）、`action_create_count`、`action_relate_count`、`action_suggest_count`、`action_needs_evidence_count`、`gap_count`（含非空 `evidence_gaps` 的邮件数）。
- **P2 隐性风险提级（`extractPromotedP2Risks`）**：当且仅当 `level === 'P2'` 且 `risk` 为非空字符串时，标记 `promoted_from_p2: true` 并提级置顶至「紧急雷达 / 优先跟进」区（排在 P0/P1 之后）；该邮件仍保留在 `P2` 分组中且 `counts.p2` 不重复计数。
- **6 级确定性行动排序（`sortDailyActions`）**：
  1. `level`：`P0 (0) < P1 (1) < P2 (2)`（未知兜底 `9`）。
  2. `disposition`：`create (0) < relate (1) < suggest (2) < needs_evidence (3)`（未知兜底 `9`）。
  3. `priority`：`high (0) < normal/medium (1) < low (2)`（未知兜底 `9`）。
  4. `deadline`：仅接受真实日历合法的 `YYYY-MM-DD`（拒绝 `2026-02-30` 等非法日期；ISO 时间戳按用户本地时区归一化）升序排列，缺省或非法值恒定置后（nulls-last）。
  5. `mail_index` 升序（缺省置后）。
  6. 原始数组下标 `index` 升序（稳定兜底）。
- **单行动期限冲突检测（`resolveDeadlineDisplay`）**：严格限定在单条 `action.deadline_sources` 内部按 `(role, applies_to)` 分组检测；同组存在多个不同合法日期时标注“期限冲突，建议先按最早日期准备并确认”，绝不跨无关邮件误报。
- **邮件组内排序（`attentionRank`）**：按 `0`（含非空 `risk`）→ `1`（含非空 `evidence_gaps` 或 `action_state === 'unknown'`）→ `2`（常规）升序，同级按 `mail_index` 升序。
- **跨信关联归一化（`normalizeConnections`）**：提取关联主题、说明与关联邮件序号并去重升序，自动过滤无有效内容且无有效关联邮件的空条目。

## 4. 双原生消费面设计

### 4.1 消费面 A：DSH 主对话晨报消息与宿主通知

定时任务完成或用户在主对话触发晨报后，Host 直接经 DSH 主对话通道投递倒金字塔结构化 Markdown（省略为空的小节），同时发送一条非侵入式宿主桌面通知：

- **非空窗口结构**：顶部一句话总览与范围/信号行（`共 N 封 · P0/P1/P2 · 风险/拟建待办/证据缺口`）→ 「优先跟进（含 P2 风险提级）」→ 「行动与待核实（按 4 类分桶）」→ 「其余重点与跨信关联」→ 「低优邮件归纳（P2 折叠为 1–3 行）」→ 底部提供一键跳转插件面板「打开晨报工作台」入口。
- **空窗口结构**：明确输出“本窗口无新增正常邮件，未调用模型”，不生成冗余空章节。
- **同日多批标识**：当日第 1 批省略批次号；后续续跑批次（`batch_seq > 1`）在标题显式标注 `（第 N 批）`。

### 4.2 消费面 B：WebUI 晨报工作台抽屉与读信页研判卡

在 `forge-mail` 原生面板内（严格遵守模块 1 `.fmail-root` 隔离与 `--dsw-*` Token 映射）提供两处原生入口：

1. **晨报工作台抽屉（`DailyBriefingDrawer.jsx`）**：
   - 顶栏支持**历史晨报下拉切换**（按日期与 `batch_seq` 区分）与**定时设置切换**；查阅历史归档晨报时顶部明确展示提示条“当前查阅历史归档晨报（日期），「今日」与截止表述均基于当日快照”，绝不将旧晨报标成“今日最新”。
   - 总览区展示一句话综述（可折叠）与非零信号徽章（`风险 N`、`证据缺口 N`），零值徽章自动隐藏。
   - 重点分诊区顶部渲染「P2 风险提级」告警条（支持点击直达原邮件），下方按 `全部 / 行动与建议 / P0 / P1 / 跨信关联 / P2 折叠` 分标签筛选；后端水合时先绑定原始 `action.index` 再排序，确保界面操作键与原始条目一一对应不漂移。
   - 当未来启用模块 4 待办域时，行动卡片直接对接一键转待办；未启用待办域前，行动卡片提供“查看原邮件”与“复制行动摘要”只读动作。
2. **读信页内嵌「晨报研判」卡（`Reader.jsx` 扩展）**：
   - 打开任一已纳入晨报分析的邮件时，阅读区头部下方按需展示可折叠的「晨报研判 · YYYY-MM-DD」卡片（展示该封邮件的 P0/P1/P2 判定、核心要点、风险提示、证据缺口与「查看完整晨报 →」跳转按钮）。
   - 该卡片仅消费本账号已持久化的晨报研判记录，不触发实时模型调用。
3. **DSH 原生定时设置面板（`BriefingSchedulePanel.jsx`）**：
   - 直接配置 DSH 原生定时规则（启用开关、工作日/每日重复、执行时间、本地时区、自动推送至主对话开关），无需用户手动拼写命令或配置外部 Cron。

## 5. Host API 与 SQLite 持久化模型

### 5.1 Host API（`/mail/v1/briefings*`，逐请求校验 IAM 与 `account_id`）

| Method & path | 请求 / 响应关键字段 | 约束 |
| --- | --- | --- |
| `GET /briefings?limit=&cursor=` | → `{items:[{runId,reportDate,batchSeq,status,counts,signals,headline,createdAt}],nextCursor}` | 仅返回当前账号列表（`limit` 默认 `20` 最大 `100`，`cursor` 为 `(report_date, batch_seq)`，不含完整 `payload_json`） |
| `GET /briefings/schedule` | → `{enabled,cadence,timeOfDay,timezone,notifyChat,lastRunAt?,nextRunAt?}` | **须先于 `GET /briefings/:runId` 注册**，避免路径参数吞掉 `schedule` |
| `PUT /briefings/schedule` | `{enabled,cadence,timeOfDay,timezone,notifyChat}` → 更新后计划快照 | 校验 IANA 时区与时间格式（`00:00–23:59`），先更新 DSH 调度器再写 SQLite（失败回滚/启动对账）；写零正文审计 |
| `GET /briefings/:runId` | → `{runId,reportDate,batchSeq,headline,counts,signals,promotedP2Risks,actions,groups,connections,emptyWindow}` | 经 `daily-view-model.mjs` 水合排序返回；先绑原始 `action.index` 再排序 |
| `POST /briefings/run` | `{mode?:"incremental/window",sinceAt?}` → `{runId,status,batchSeq,emptyWindow}` | `mode:"window"` 严禁修改增量游标（`sinceAt` 为 ISO-8601 UTC 或 epoch ms，上限 `7` 天）；每账号单飞锁（冲突返 `409 BRIEFING_IN_FLIGHT`）；空窗口短路 |
| `GET /messages/:id/briefing-insight` | → `{available,runId?,reportDate?,level?,summary?,risk?,evidenceGaps?}` | 只读 JOIN `mail_daily_report r`（`r.status = 'ready'`），按 `r.created_at DESC, r.report_date DESC, r.batch_seq DESC LIMIT 1` 取最新，不触发模型调用 |

### 5.2 SQLite 扩展表（`STRICT`，随本模块迁移追加至插件库）

```sql
CREATE TABLE mail_daily_report (
  run_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  report_date TEXT NOT NULL,
  batch_seq INTEGER NOT NULL CHECK(batch_seq >= 1),
  status TEXT NOT NULL CHECK(status IN ('ready','empty','failed')),
  cursor_start TEXT,
  cursor_end TEXT,
  report_hash TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  counts_json TEXT NOT NULL CHECK(json_valid(counts_json) = 1),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json) = 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, report_date, batch_seq),
  UNIQUE(account_id, run_id)
) STRICT;

CREATE TABLE mail_daily_report_email (
  run_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('P0','P1','P2')),
  has_risk INTEGER NOT NULL DEFAULT 0 CHECK(has_risk IN (0,1)),
  has_gap INTEGER NOT NULL DEFAULT 0 CHECK(has_gap IN (0,1)),
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json) = 1),
  PRIMARY KEY(run_id, message_id),
  FOREIGN KEY(account_id, run_id) REFERENCES mail_daily_report(account_id, run_id) ON DELETE CASCADE,
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE CASCADE
) STRICT;

CREATE TABLE mail_daily_schedule (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  cadence TEXT NOT NULL DEFAULT 'weekdays' CHECK(cadence IN ('daily','weekdays')),
  time_of_day TEXT NOT NULL DEFAULT '08:30' CHECK(time_of_day GLOB '[0-1][0-9]:[0-5][0-9]' OR time_of_day GLOB '2[0-3]:[0-5][0-9]'),
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  notify_chat INTEGER NOT NULL DEFAULT 1 CHECK(notify_chat IN (0,1)),
  dsh_schedule_id TEXT,
  last_run_at TEXT,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX idx_mail_daily_report_acct_date
  ON mail_daily_report(account_id, report_date DESC, batch_seq DESC);
CREATE INDEX idx_mail_daily_report_email_msg
  ON mail_daily_report_email(account_id, message_id);
```

- **游标、日期与摘要规范**：`cursor_start` / `cursor_end` 统一使用规范化复合游标元组 JSON `{"receivedAt":<epoch_ms>,"messageId":"<id>"}`（对齐模块 8 `mail_message` 主键与时间戳）；`report_date`（`YYYY-MM-DD`）按 `mail_daily_schedule.timezone`（回退 `'Asia/Shanghai'`）格式化；`report_hash` 固定为 `"sha256:" + lowercase(SHA-256(RFC 8785 JCS(payload)))`（须使用合规 RFC 8785 实现并排除 `report_hash`/`created_at`/`updated_at` 易变字段）。
- **定时补偿与主体绑定**：`mail_daily_schedule` 绑定创建员工身份与当前 `account_id`，取回或查询结果时复核授权；补跑判定式为 `now > latest_slot_in_tz && (last_run_at IS NULL || last_run_at < latest_slot_in_tz)`（夏令时跳过不存在时刻、回拨仅取首次），休眠或 IAM 过期后最多补跑一次增量窗口。
- **幂等与崩溃恢复**：`run_id` 由 `sha256(account_id + mode + cursor_start + cursor_end)` 确定性派生（重试复用同一 `run_id`），`batch_seq = COALESCE(MAX(batch_seq), 0) + 1` 在 `BEGIN IMMEDIATE` 内分配；同一 `run_id` 重试采用 `ON CONFLICT(run_id) DO UPDATE` 幂等落库，仅 `status = 'ready'` 提交成功后才推进增量游标。
- **零正文审计**：晨报生成、定时变更与失败事件均追加写入模块 8 的 `mail_audit_event`，仅记录 `run_id`、结果码、邮件计数与耗时，严禁写入邮件主题、正文或研判文本。

## 6. 独立验收矩阵（待建包后执行）

| 门禁 ID | 验证项 | 可判定通过标准 |
| --- | --- | --- |
| `M10-01` | 垃圾隔离与空窗口短路 | `spam_state IN ('spam','unknown')` 邮件绝不进入 `briefing-v2` 与 `ctx.llm`；空窗口返回 `status = 'empty'` 且 `ctx.llm` 调用次数为 `0` |
| `M10-02` | 视图模型纯函数与排序确定性 | 覆盖 P2 隐性风险提级（不重计 `counts.p2`）、6 级行动排序（含 `normal/medium` 与非法日期 nulls-last）、单行动多口径期限冲突检测、跨信关联过滤与 `attentionRank` |
| `M10-03` | 双消费面同口径与下标稳定 | DSH 主对话投影与 `GET /briefings/:runId` 共享同一 `signals` 与排序顺序；水合排序后 `action.index` 保持原下标，历史快照显式提示且不伪装“今日最新” |
| `M10-04` | 多批续跑与幂等落库 | 同日连续触发递增 `batch_seq` 且不覆盖旧批；同 `run_id` 崩溃重试幂等且不推进未成功游标；跨账号访问返回零命中 |
| `M10-05` | 读信页研判卡与定时集成 | `GET /messages/:id/briefing-insight` 准确返回最近研判且不触发模型调用；定时配置变更同步 DSH 调度句柄并在 IAM 失效时静默跳过 |
| `M10-06` | 外部通道零残留与零正文审计 | 源码与产物零 Obsidian/飞书/旧 CLI 依赖；`mail_audit_event` 零正文、零主题、零邮箱地址 |
