# 模块 4：今日工作台、邮件待办与 2-Pane 知识／附件／规则工作台（Stage 3）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040D |
| 文档名称 | 模块 4：今日工作台、邮件待办与 2-Pane 知识／附件／规则工作台（Stage 3） |
| 版本 | V1.0.3 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-01 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 今日工作台、邮件待办、外发承诺回执、知识卡片、确定性优先级规则、结构化本地检索（FTS5 trigram + 有界 `LIKE` 回退）与受控附件预览已完成离线实现与本地模拟双主题预览；`040D-Q1` 的本机 FTS5 参考探针脚本已入库（企业真实大邮箱实测待验）；`040D-Q2` 已由项目负责人确认（2027-01-01，本机附件总缓存默认不限配额、保留单文件 `2 GB` 上限、不另接插件内独立杀毒或二次内容 DLP）；真实企业实机与桌面宿主验收仍待完成。本机静默流式附件存储库见 `#1408`，Office/CSV/Markdown 只读预览与多附件 ZIP 打包见 `#1407`。 |
| 模块状态 | 离线实现与本地模拟双主题预览通过（部分测试维度待补，企业实机与桌面宿主待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、统一数据架构[模块 9](09-sqlite-data-model.md)（`CORP-DSH-DESIGN-040I`）、[小原 Work UI 设计规范](../ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`），以及 `@heluo/forge-plugin-mail` 在 `origin/main`（`8d502eb6`）的领域源码与离线单测。

## 1. 阶段定位与核验边界

### 1.1 当前实现与核验边界

本模块在统一 SQLite 业务库（Schema 版本、表数与索引见[模块 9](09-sqlite-data-model.md)）上以纯增量方式承载今日工作台、邮件待办、外发承诺与回执、本地知识卡片、受控附件中心、统一本地检索与确定性优先级规则：

1. **已离线实现（细分覆盖见 §7）**：`src/domain/today.mjs`、`src/domain/todos.mjs`、`src/domain/commitments.mjs`、`src/domain/knowledge.mjs`、`src/domain/priority-rules.mjs`、`src/domain/search.mjs`、`src/domain/draft-attachments.mjs`、`src/domain/attachment-preview.mjs` 及对应 `src/routes/workbench-routes.mjs`、`src/ui/TodayWorkbench.tsx`、`src/ui/TodosPanel.tsx`、`src/ui/KnowledgeWorkbench.tsx`、`src/ui/PriorityRulesPanel.tsx`、`src/ui/GlobalSearchModal.tsx` 已在 `origin/main` 完成离线实现并经本地模拟宿主双主题预览；各项单测覆盖边界以 §7 与[实测记录](../verification/forge-plugin-mail.md)为准。
2. **待目标终端与企业实机确认**：锁定运行态 `FTS5` 与 `trigram` 分词的真实企业大邮箱耗时（`040D-Q1`，可复跑探针脚本已入库，本机参考结果见[实测记录](../verification/forge-plugin-mail.md)）仍待实测；`040D-Q2` 已确认（见 §7 待确认表）。
3. **关联独立增量**：本机静默流式附件存储库由 `#1408` 独立跟踪，Office/CSV/Markdown 只读预览与多附件 ZIP 打包由 `#1407` 独立跟踪，均不与本稿的 `origin/main` 基线结论混同。
4. **历史重算事务一致性**：历史优先级重算不依赖整库磁盘拷贝，采用 SQLite 单写事务与 `mail_priority_history_receipt` 回执实现原子应用与失败回滚。

### 1.2 核心架构边界

- **Host 唯一权威写入口**：邮件分诊、待办、外发承诺、知识卡片、规则与搜索索引均归 `@heluo/forge-plugin-mail` 的 Host 所有，按 `account_id` 强隔离；Client 仅经受控 `/mail/v1/*` API 提交命令与乐观锁版本，不直连 SQLite。
- **确定性优先，不静默调模型**：今日分组、待办、知识草稿、附件索引、承诺核对与优先级均由确定性字段与用户显式输入产生；需要 AI 辅助提炼时，用户显式经[模块 5 §3.3](05-native-ecosystem-linkages.md#33-原生-ai-协助与-dsh-主对话交接) 交接至主对话，主对话输出不自动回填本模块。
- **严格垃圾隔离（`spam_state === 'clean'`）**：仅 `spam_state === 'clean'` 的非垃圾邮件可进入今日高优分组、待办来源、知识来源草稿、附件预览/下载与本地检索；`spam` 与 `unknown` 一律排除。
- **视觉与容器隔离**：全部组件以 `.tsx` + `.css` 纳入[模块 8 §4.1](08-v1-implementation-contract.md#41-前端工程形态原生-dsh-插件-tsx-多文件源码-esbuild-单文件产物) 打包链，类名统一 `.fmail-*`；2-Pane 左栏宽度 `clamp(284px, 27cqi, 344px)`，右栏 `flex: 1; min-width: 0`，根宽 `≤ 920px` 切换单栏钻取；固定定位浮层不受 `container-type: inline-size` 包含块偏移影响。

## 2. 今日工作台（Today）

### 2.1 三视图确定性投影与驾驶舱

`GET /mail/v1/today`（`src/domain/today.mjs`）驱动 `src/ui/TodayWorkbench.tsx`，提供真实 `tablist` 互斥分段切换（**今天** / **等待中** / **持续跟踪**），并汇总 `generatedAt`、`todayDate`（`Asia/Shanghai`）、未读统计与排期容量（`N/5`）：

| 视图 | Host 投影来源 | 卡片与操作 |
| --- | --- | --- |
| **今天** | `focusMessages`：`spam_state === 'clean'`、`direction === 'inbound'`、`triage_state === 'open'` 且 `priority IN ('P0', 'P1')`（最多 10 封，含 `replied` 已回复信号）；`pendingConfirmations`：有效且未过期的 `mail_send_confirmation` 摘要；`todayTodos`：`status = 'open'` 且非 `waiting` 桶、`dueDate <= todayDate` 或 `plannedFor === todayDate` 或 `snoozedUntil <= nowIso` | 邮件卡展示优先级、纯文本主题、发件人与已回复标识，支持「打开原信」「重点延后预设」「标为已处理」；待确认发送卡直达发送审批台；待办卡支持「完成」 |
| **等待中** | `waitingTodos`：`status = 'open'` 且 `lifecycleBucket === 'waiting'` 的待办（含 `waitingOn`、`waitingSince`）；同时衔接 `outstandingCommitments` 外发承诺/派单（`mail_commitment` + `mail_commitment_receipt`） | 展示等待对象、提醒梯队（`overdue` / `due_today` / `d1` / `d3` / `d7` / `scheduled`）、逐收件人回执状态，支持「查看原信」「自动核对回执」「确认/免回」「完成」 |
| **持续跟踪** | `followingTodos`：`status = 'open'` 且不属于「今天」与「等待中」的待办（与前两视图严格互斥） | 展示计划/到期时间，支持「完成」「安排今天」「打开原信」 |

- **外发承诺与回执跟踪（`src/domain/commitments.mjs`）**：发出的派单或承诺独立于晨报游标窗口留存，支持创建/编辑/取消/完成（`expectedVersion` 乐观锁），`POST /commitments/:id/reconcile` 按直接回复、跨线索 `References` 与抄送代回候选确定性匹配；代回候选永不自动确认，全部收件人回执为 `confirmed` 或 `waived` 前禁止整单标为完成。
- **版本化写命令与 15 秒撤销**：邮件分诊变更（`open` / `done` / `snoozed` / `archived`）依赖 15 秒快速撤销窗口（`TRIAGE_UNDO_WINDOW_MS = 15_000`）与状态核验（`mail_triage` 无 `version` 列，不设独立乐观锁）；待办、知识与承诺变更统一携带 `expectedVersion`，版本不符返回 `409` 且不伪造成功。
- **零泄露计数摘要**：`counts` 仅聚合计数指标（`inboxUnread`、`cachedInboxUnread`、`inboxHasMore`、`unreadClean`、`snoozedCount`、`openTodoCount`、`waitingTodoCount`、`followingTodoCount`、`todayTodoCount`、`pendingSends`、`outstandingCommitments`），不包含正文、主题或邮箱地址。

## 3. 邮件待办（`mail_todo`）

- **独立实体与弱锚点**：待办存储于 `mail_todo`，通过可选 `message_id` 关联同账号邮件，查询时左联读取主题与文件夹。原信缺失时保持待办记录可管理，不静默改绑。
- **字段契约（`src/domain/todos.mjs`）**：
  - `status`：`open` | `done` | `dismissed`（列表筛选另支持 `waiting` 与 `all`）
  - `lifecycleBucket`：`active` | `waiting`（含可选 `waitingOn` 纯文本与 Host 维护的 `waitingSince`）
  - `priority`：`high` | `normal` | `low`
  - `provenance`：`manual` | `ai_assisted` | `briefing`
  - 日期字段：`dueDate`、`plannedFor`（均校验真实公历 `YYYY-MM-DD`）、`snoozedUntil`（ISO-8601 UTC）
- **显式创建、IME 保护与乐观锁**：顶部快速输入仅在非 IME 组合态下提交；更新接口（`PATCH /todos/:id`）强制核验 `expectedVersion`，冲突返回 `409`。

## 4. 2-Pane 知识卡片与受控附件中心

在工作台内提供模块化管理面板：`知识卡片`、`优先级规则` 与读信/写信联动的安全附件入口。

### 4.1 知识卡片（`mail_knowledge_card`）

- **定位与隔离**：当前员工在当前邮箱账号下的本地个人邮件笔记，不自动发布至企业知识库，不跨账号共享。
- **模型与生命周期（`src/domain/knowledge.mjs`）**：
  - `kind`：`fact` | `decision` | `contact_note` | `process` | `summary`
  - `status`：`draft` → `confirmed` → `archived`（经 `POST /knowledge/:id/confirm`、`POST /knowledge/:id/archive`、`POST /knowledge/:id/restore` 流转，全部携带 `expectedVersion`）
  - `provenance`：`manual` | `ai_assisted`；标签上限 `16` 条、单标签 `≤ 32` 字符，标题 `≤ 160` 字符，摘要 `≤ 4000` 字符。
- **AI 可见性门槛与安全渲染**：仅 `status = 'confirmed'` 的卡片面向只读原生工具（`forge_mail_search`、`forge_mail_knowledge`）暴露；内容以纯文本节点渲染，禁止 `dangerouslySetInnerHTML`。
- **确定性来源草稿**：`POST /knowledge/from-message` 仅对 `spam_state === 'clean'` 邮件开放，从纯文本摘录生成 `draft` 卡片并关联 `source_message_id`，不调用模型。

### 4.2 受控附件中心（`mail_attachment` / `mail_draft_attachment`）

- **不透明引用与零路径暴露**：Client 不提交或接收本机磁盘路径；所有读信附件以当前账号会话内有效的不透明 `attachmentId` 访问。仅 `spam_state === 'clean'` 邮件的附件允许列出、预览、下载或引用至草稿。
- **草稿附件原子暂存（`mail_draft_attachment`，表结构见[模块 9](09-sqlite-data-model.md)）**：写信工作台支持本地附件上传暂存与 SHA-256 `draftDigest` 绑定；修改附件或正文即令旧发送确认单失效；`SendGate` 发送前复核附件状态、大小上限及共享 DLP 附件名/文本扫描结果，任一失效即阻断投递。
- **安全预览白名单（`src/domain/attachment-preview.mjs`；具体体积上限见[模块 8](08-v1-implementation-contract.md) 与[实测记录](../verification/forge-plugin-mail.md)）**：
  - 允许内联预览：安全位图（`png`/`jpeg`/`webp`/`gif`/`bmp`/`avif`）、`application/pdf` 及纯文本类格式；通过魔数嗅探（`sniffBinaryMime`）校验二进制类型，**严禁 `image/svg+xml`、`text/html`、`application/xhtml+xml` 内联预览或执行**。
  - **本机优先受控附件存储**：默认不限总缓存配额（`DEFAULT_ACCOUNT_QUOTA_BYTES = 0`，默认不执行 LRU 淘汰；显式配置正数时启用 LRU），单文件保护上限 `2 GB`；后台 `low` 优先级自动缓存施加队列上限（`MAX_LOW_QUEUE_SIZE = 256`）并在本机可用磁盘 `< 2 GB`（`fs.statfs`）时自动暂停后台缓存并向设置页反馈真实 `diskLow` 警告（手动点击仍可按需下载）。同时支持 Office（DOCX/XLSX/PPTX）/CSV/Markdown 只读预览与多附件异步 ZIP 打包下载。

## 5. 统一本地检索（`mail_message_fts`）

- **入口与快捷键隔离**：仅当邮件面板激活、焦点在 `.fmail-root` 非输入态且非 IME 组合态时打开 `GlobalSearchModal.tsx`，不劫持宿主 `⌘K`/`Ctrl+K`。
- **NFKC 规范化与内联结构化语法（`src/domain/search.mjs`）**：`GET /mail/v1/search` 在保留自由词的同时解析以下安全内联操作符：`from:<val>`、`has:attachment`、`is:unread`、`is:read`、`p:p0|p1|p2`、`dir:in|out`、`after:YYYY-MM-DD`、`before:YYYY-MM-DD`，并校验真实公历日期与显式枚举参数。
- **双引擎与安全摘要**：
  - 自由词长度 `≥ 3` 且 `mail_message_fts` 可用时优先使用 `FTS5` `trigram` 短语匹配（安全转义双引号，避免解析异常），结果返回 `engine: 'fts5_trigram'`。
  - 短词（`< 3` 字符）或 `FTS5` 不可用/异常时自动回退为有界转义 `LIKE` 扫描（`engine: 'like'`），严格隔离 `spam_state !== 'clean'` 邮件。
  - `buildMatchExcerpt` 剥离 Unicode Bidi 控制字符并生成有界单行命中摘要，以纯文本节点渲染，禁止 HTML 注入；支持 `confirmedKnowledgeOnly` 开关供只读 AI 工具复用。

## 6. 确定性优先级规则工作台（`mail_priority_rule`）

### 6.1 规则模型与校验

规则存储于 `mail_priority_rule`，`src/domain/priority-rules.mjs` 支持 CRUD（`GET/POST /priority-rules`、`PATCH/DELETE /priority-rules/:id`）与重排（`POST /priority-rules/reorder`）：

- `mode`：`fixed` | `watch`（`watch` 规则的 `targetPriority` 恒为 `P1`）。
- `targetPriority`：`P0` | `P1` | `P2`。
- `match`：白名单键 `{ fromDomains, fromEmails, subjectKeywords, toOnly }`（各列表去重、限项数 `≤ 32`、单项 `≤ 120` 字符，且至少包含一项有效条件）。
- `label`：非空且 `≤ 80` 字符；拒绝未知字段与非法枚举。

### 6.2 确定性判级顺序（`evaluateMessagePriority` 真实执行序）

1. **垃圾与未判级隔离**：`spam_state === 'spam'` 直接记 `P2 / spam`；`spam_state !== 'clean'` 记 `P2 / unclassified`。仅 `spam_state === 'clean'` 继续。
2. **启用 `fixed` 规则（按 `ordinal ASC`、`rule_id ASC`）**：命中首条适用规则即返回 `targetPriority / rule_fixed`；若候选为 `P0` 但本人不在 `To`（`!inTo`），该条不适用并继续向下匹配（防抄送/群发误提级）。
3. **系统默认判级**：合并主题与摘要检测处理动作词（`ACTION_VERB_RE`：`提交|确认|审批|回复|填写|报送|反馈|整改|完成|汇报|办理|落实|签署|核对`）与仅按主题检测例行模式（`ROUTINE_RE`：`周报|月报|双周|工作总结|获奖.*名单|公示|通知公告|例会`）。不含动作词且匹配例行模式判 `P2 / system_routine`；否则若本人在 `To` 判 `P0 / system_direct`；其余判 `P2 / system_default`。
4. **启用 `watch` 规则（仅当第 3 步为 `P2` 时）**：按 `ordinal ASC` 命中首条规则升至 `P1 / priority_watch`。

### 6.3 历史邮件重算（Dry-Run 与单事务应用）

`POST /mail/v1/priority-rules/recalculate` 支持：

1. **预览（`{ dryRun: true }`）**：仅对当前账号 `spam_state = 'clean'` 的 `mail_message` 行调用 `evaluateAccountRows` 求值（`spam`/`unknown` 不纳入重算范围），统计并跳过人工判级（`priority_source IN ('manual', 'user_manual')`），返回受影响统计与样本，零写盘。
2. **单事务应用（`{ dryRun: false }`）**：在 `withImmediateTransaction` 单写事务内将变更 upsert 入库，**严格跳过所有人工判级（`manual`/`user_manual`）与非 `clean` 邮件**，并写入 `mail_priority_history_receipt` 回执与零正文审计事件。

## 7. 验收矩阵与待确认表

| 编号 | 验收维度 | 可判定通过标准 | 当前状态 |
| --- | --- | --- | --- |
| `M4-01` | 今日工作台、承诺与 15 秒撤销 | `spam_state !== 'clean'` 不进入高优与概览；三视图互斥；代回不自动确认；超过 15 秒撤销返回 `STALE_REVISION` | 离线单测通过；企业实机待验 |
| `M4-02` | 待办锚点、IME 与并发 | IME 组合态 `Enter` 不提交；`expectedVersion` 冲突返回 `409`；`lifecycleBucket` 与日期校验严格 | 离线单测通过（含 `TodosPanel` 与 `GlobalSearchModal` IME `Enter` 防提交）；桌面宿主待验 |
| `M4-03` | 知识生命周期与安全 | 仅 `confirmed` 卡片面向 AI 检索；流转均校验 `expectedVersion`；纯文本渲染零 HTML 注入 | 离线单测通过（含 `confirmedKnowledgeOnly` 排除 `draft`/`archived`）；企业实机待验 |
| `M4-04` | 附件不透明引用与隔离 | 零磁盘路径参数；非 `clean` 禁预览/下载/引用；SVG/HTML 禁内联；`draftDigest` 绑定发前复核 | 离线单测通过；企业实机待验 |
| `M4-05` | 优先级规则与历史重算 | 覆盖 `fixed` → 默认 → `watch` 顺序、`P0 inTo` 守卫、Dry-Run 与单事务回滚回执 | 离线单测通过（含 SQLite 触发器故障注入回滚断言）；企业实机待验 |
| `M4-06` | 本地检索与容器边界 | `/` 不劫持宿主 `⌘K`；FTS5/LIKE 均隔离非 `clean`；NFKC 与内联语法生效；Bidi 剥离摘要 | 离线单测通过；目标机与企业真实大邮箱 `FTS5` 待验 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040D-Q1` | 锁定 `.dsh-version` 及目标升级运行态下 `node:sqlite` `ENABLE_FTS5` + `trigram` 核验（可复跑探针脚本 `scripts/probe/run-mail-m0b-probe.mjs` 已随 `#1429` 入库）与企业真实大邮箱检索耗时核验 | DSH 平台组 | 企业默认启用切换前 |
| `040D-Q2` | 本机附件缓存配额上限、附件内容 DLP 覆盖范围与病毒扫描接入要求 | 项目负责人（2027-01-01 已确认） | **已确认（本机优先）**：默认不限总缓存配额（`quotaBytes = 0`，默认不执行 LRU 淘汰；保留用户手动清理与显式正数配额覆盖能力），单文件保护上限 `2 GB`；后台 `low` 自动缓存队列上限 `256`，本机可用磁盘 `< 2 GB` 时暂停后台自动缓存并展示 `diskLow` 警告（手动点击仍可按需下载）；插件内不另接独立杀毒或二次内容 DLP |
