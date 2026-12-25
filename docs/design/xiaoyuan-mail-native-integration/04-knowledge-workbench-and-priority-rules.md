# 模块 4：今日工作台、邮件待办与 2-Pane 知识／附件／规则工作台（Stage 3）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040D |
| 文档名称 | 模块 4：今日工作台、邮件待办与 2-Pane 知识／附件／规则工作台（Stage 3） |
| 版本 | V0.9.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 归属 Stage 3（V2.0）规划草案，依赖 Stage 1（[模块 8](08-v1-implementation-contract.md)）交付并通过 §1.1 全部立项前置门禁后方可升评审稿并建包。 |
| 模块状态 | 规划 |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、统一数据架构[模块 9](09-sqlite-data-model.md)（`CORP-DSH-DESIGN-040I`）、[小原 Work UI 设计规范](../ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`），以及上游 Zy-Mail `v2.0.11` 优先级规则与工作台交互参照。

## 1. 阶段定位与立项前置门禁

### 1.1 立项前置门禁与待解事项

本模块在 Stage 1 基础收发闭环与统一 SQLite 基表之上，以纯增量方式引入今日工作台、邮件待办、本地知识卡片、受控附件中心、本地检索与确定性优先级规则（对应[模块 9 §5](09-sqlite-data-model.md#5-stage-3-增量表工作台附件fts5-与确定性规则) 的 Stage 3 增量表）。升评审稿与实施前必须满足以下四项门禁：

1. **Stage 1 基线验收通过**：依赖 `mail_message`（含 `spam_state`、`is_read`、`thread_id`）、`mail_draft`、`mail_send_job` 与零正文审计体系已落盘稳定运行。
2. **`FTS5` 与中文检索运行态核验**：在锁定 `.dsh-version` 的 Electron/Node 运行态实测 `node:sqlite` 的 `FTS5` 与 `trigram` 分词可用性；不可用时确认有界 `instr` 降级性能阈值。
3. **附件解析与 DLP 扩展门禁**：启用附件下载与引用至草稿前，须完成附件白名单预览、不透明内容寻址存储、MIME 嗅探、大小上限及与[模块 6](06-security-dlp-sync-and-verification.md) 一致的发送前附件状态/摘要复核评审。
4. **历史重算事务一致性（摒弃整库文件备份假设）**：历史优先级重算不依赖整库磁盘拷贝，改由 SQLite 单事务版本化快照与受控 `mail_priority_history_receipt` 回执实现原子应用与失败回滚。

### 1.2 核心架构边界

- **Host 唯一权威写入口**：邮件分诊、待办、知识卡片、规则与搜索索引均归 `@heluo/forge-plugin-mail` 的 Host 所有，按 `account_id` 强隔离；Client 提交命令与 `expectedVersion`/`expectedRevision`，不直连 SQLite。
- **确定性优先，不静默调模型**：今日分组、待办、知识草稿、附件索引与优先级均由确定性字段与用户显式输入产生；需要 AI 辅助提炼时，用户显式经[模块 5 §3.3](05-native-ecosystem-linkages.md#33-原生-ai-协助与-dsh-主对话交接) 交接至主对话，主对话输出不自动回填本模块。
- **严格垃圾隔离（`spam_state === 'clean'`）**：仅 `spam_state === 'clean'` 的非垃圾邮件可进入今日高优分组、待办来源、知识来源草稿、附件中心与 `mail_message_fts` 检索索引；`spam` 与 `unknown` 一律排除。
- **视觉与容器隔离**：全部组件以 `.tsx` + `.css` 纳入[模块 8 §4.1](08-v1-implementation-contract.md#41-前端工程形态原生-dsh-插件-tsx-多文件源码-esbuild-单文件产物) 打包链，类名统一 `.fmail-*`；2-Pane 左栏宽度 `clamp(276px, 26cqi, 328px)`，右栏 `flex: 1; min-width: 0`，根宽 `≤ 920px` 切换单栏钻取。

## 2. 今日工作台（Today）

### 2.1 三视图确定性投影

复用 `forge-mail` 顶栏 `今日工作台` 入口，提供真实 `tablist` 分段切换（**今天** / **等待中** / **持续跟踪**），顶部展示 `更新于 HH:mm`（Host `asOf`）与手动刷新按钮：

| 视图 | Host 投影来源 | 卡片与操作 |
| --- | --- | --- |
| **今天** | `高优待处理`：`spam_state === 'clean'`、`archived_at IS NULL`、`handled = 0` 且 `priority IN ('P0', 'P1')` 的入站邮件；`待确认发送`：Stage 1 中有效 `mail_send_confirmation` 摘要；`到期待办`：`status = 'open'` 且 `due_at` 已到期、`planned_for` 为今天或 `snoozed_until` 已到期 | 邮件卡展示优先级、判级 `reason_code`、纯文本主题、发件人；支持「打开原信」「回复」「标为已处理」。待办卡支持「完成」 |
| **等待中** | `status = 'waiting'` 的待办（`waiting_on` 为用户自填纯文本，`waiting_since` 由 Host 记录） | 展示标题、等待对象、等待时长（`tabular-nums`）、「查看原信」「转为处理中」「完成」 |
| **持续跟踪** | `status = 'open'` 且未到期/未计划到今天/稍后提醒未到点的待办（与「今天」互斥） | 展示标题、计划/到期时间、「完成」「安排今天」「打开原信」 |

- **轻量计数概览**：右上角「今日概览」抽屉只汇总当次 Host 返回的计数（高优待处理、到期待办、待确认发送、等待中、稍后提醒）；用户显式点击「复制计数摘要」仅复制日期与数字，不含正文、主题或标题。
- **版本化写命令与 5 秒撤销**：邮件 `标为已处理`/`稍后提醒` 经[模块 6 §3.3](06-security-dlp-sync-and-verification.md#33-coremail-http-传输剖面与-host-窄端口) 的 `MailFlagPort` 与 `mail_triage.version` 乐观锁执行；待办状态变更使用 `mail_todo.version` 乐观锁。5 秒快速撤销仅对仍处于该次写后版本的对象生效，版本已变或超时一律拒绝且不伪造成功。

## 3. 邮件待办（`mail_todo`）

- **独立实体与弱锚点**：待办存储于 `mail_todo`（DDL 见[模块 9 §5](09-sqlite-data-model.md#5-stage-3-增量表工作台附件fts5-与确定性规则)），仅以 `source_message_id` 关联同账号邮件，不在待办表冗余拷贝可变主题。原信删除或不可访问时显示「原信不可用」，不静默改绑。
- **显式创建与 IME 保护**：顶部快速输入仅在非 IME 组合态下按 `Enter` 提交；从 `spam_state === 'clean'` 邮件点击「添加待办」打开预填标题与 `source_message_id` 的表单，由用户确认保存（若 Stage 2 每日晨报已启用，支持从晨报行动卡一键预填该表单）。
- **乐观锁冲突**：写请求携带 `expectedVersion`，版本不符返回 `409` 并保留用户输入供重载或复制。

## 4. 2-Pane 知识卡片与受控附件中心

在 `知识与规则` 主页签内提供分段切换：`知识卡片`、`附件中心`、`优先级规则`。

### 4.1 知识卡片（`mail_knowledge_card`）

- 定位为当前员工在当前邮箱账号下的**本地个人邮件笔记**，不自动发布至企业知识库，不跨账号共享。
- **草稿/确认门禁与安全渲染**：新建或编辑均置 `status = 'draft'`（600ms 停顿自动保存），**仅 `status = 'confirmed'` 的卡片进入本地检索索引**；编辑已确认卡片立即退回 `draft` 并移出索引，防止未经审阅内容污染检索。Markdown 仅允许安全子集，原始 HTML 一律转义为纯文本，禁止 `dangerouslySetInnerHTML`。
- **确定性来源草稿**：仅对 `spam_state === 'clean'` 邮件开放「生成来源草稿」，按纯文本摘录生成 `draft` 卡片并记录 `source_refs_json`，不调用模型，不复制活动 HTML 或远程图片。

### 4.2 受控附件中心（`mail_attachment` / `mail_draft_attachment`）

- **不透明引用与零路径暴露**：Client 永不提交或接收本机磁盘路径；所有附件以当前账号会话内有效的不透明 `attachmentId` 访问。仅 `spam_state === 'clean'` 邮件的附件可列出、预览、另存为或引用至写信草稿。
- **安全预览白名单**：仅纯文本（受大小上限约束，参考 `2 MiB`）与安全位图（`png`/`jpeg`/`webp`/`gif`）允许受控预览；**HTML、SVG、PDF、Office 文档、脚本与压缩包一律禁止面板内联执行或预览**，仅提供经文件名净化的「另存为」系统下载。
- **草稿引用与发前复核**：引用至写信草稿时写入 `mail_draft_attachment`（绑定 `draft_id`、`revision`、`attachment_id`、`sha256`、`byte_size`）；发信前 `SendGate` 重新校验来源邮件仍为 `spam_state === 'clean'`、摘要一致且未超限，任一失效即阻断发送。

## 5. 统一本地检索（`mail_message_fts`）

- **入口与快捷键隔离**：仅当邮件面板激活、焦点在 `.fmail-root` 非输入态且非 IME 组合态时按 `/`（或点击顶栏搜索按钮）打开 `.fmail-root` 内模态；绝不劫持宿主 `⌘K`/`Ctrl+K`。
- **检索范围与降级**：仅检索当前账号 `spam_state === 'clean'` 邮件元数据与摘要、对应附件名、`status = 'confirmed'` 知识卡片与待办。启动探测 `FTS5` + `trigram` 可用性；不可用或中文短词退化为有界 `instr` 子串扫描并标注「当前为受限搜索」。高亮片段以纯文本节点渲染，禁止作为 HTML 注入。

## 6. 确定性优先级规则工作台（`mail_priority_rule`）

### 6.1 规则模型与校验

规则存储于 `mail_priority_rule`（每账号最多 200 条），支持 `type: 'sender' | 'keyword'`、`match_mode: 'exact' | 'contains'`（非 `legacy` 的 `sender` 仅允许 `exact`，`keyword` 恒为 `contains`）、`rule_mode: 'fixed' | 'watch'`（`watch` 级别恒为 `P1`）。拒绝控制字符、正则表达式、脚本与语义重复项。规则读取异常时进入 `degraded` 态，禁用编辑并仅回退系统默认分诊。

### 6.2 确定性判级顺序（Host 顺序执行）

1. **垃圾隔离**：`spam_state === 'spam'` 直接记 `P2 / spam`；`spam_state === 'unknown'` 记为未判级，不进今日高优。仅 `spam_state === 'clean'` 继续。
2. **系统默认分**：主题含处理动作词（`提交|确认|审批|回复|填写|报送|反馈|整改|完成|汇报|办理|落实|签署|核对`）视为非例行；不含动作词且匹配例行模式（`周报|月报|双周|工作总结|获奖.*名单|公示|通知公告|例会`）判 `P2 / system_routine`；非例行且本人在 `To` 精确匹配判 `P0 / system_direct`；其余 `P2 / system_default`。
3. **固定规则（`fixed`）**：按 `ordinal` 升序匹配第一条适用启用规则；若候选为 `P0` 但本人不在 `To`，该条不适用并继续向下匹配。
4. **关注规则（`watch`）**：无固定规则命中且系统默认为 `P2` 时，首条命中升至 `P1 / priority_watch`。
5. **无命中**：保持系统默认分与受控 `reason_code`。

### 6.3 历史入站邮件重算（Dry-Run 与单事务应用）

1. **预览（Dry-Run）**：仅针对 Host 已保存 `revision` 的当前账号 `spam_state === 'clean'` 入站历史邮件，返回 `{ revision, preview_token, scanned, changed, reason_only, preserved_manual, skipped_non_clean, samples }`（`samples ≤ 20`）。`preview_token` 短时有效、单次消费并绑定规则版本与范围。
2. **单事务应用**：应用时在单写事务内复核 `revision` 与未消费 `preview_token`，跳过所有 `manual_override = 1` 与 `spam_state !== 'clean'` 的邮件，仅更新自动判级与 `reason_code`，不修改已读/已处理/归档态；发生异常时整体回滚事务，不依赖外部文件备份。

## 7. 验收矩阵与待确认表

| 编号 | 验收维度 | 可判定通过标准 |
| --- | --- | --- |
| `M4-01` | 今日工作台与共享撤销 | `spam_state !== 'clean'` 不进入高优与概览；乐观锁 5 秒撤销对已变更版本拒绝且不伪成功 |
| `M4-02` | 待办锚点、IME 与并发 | IME 组合态 `Enter` 不提交；`expectedVersion` 冲突返回 `409`；原信不可用时显示提示不错配 |
| `M4-03` | 知识草稿、索引门槛与安全 | 未确认 `draft` 不入检索；编辑 `confirmed` 立即退回 `draft` 并移出索引；Markdown 原样 HTML 零执行 |
| `M4-04` | 附件不透明引用与隔离 | 零磁盘路径参数；`spam`/`unknown` 附件禁预览/下载/引用；HTML/SVG/PDF 禁内联预览；发前复核来源与摘要 |
| `M4-05` | 优先级规则与历史重算 | 覆盖全部判级顺序、200 条上限与 `409` 冲突；Dry-Run 预览与单事务重算跳过手工判级与非 `clean` 邮件 |
| `M4-06` | 本地检索与容器边界 | `/` 不劫持宿主 `⌘K`；FTS5 与有界 `instr` 降级均正确隔离非 `clean` 邮件；2-Pane 遵循 `.fmail-*` 与 `cqi` |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040D-Q1` | 锁定 `.dsh-version` 下 `node:sqlite` `FTS5` 与 `trigram` 分词的实机编译支持情况 | DSH 平台组 | Stage 3 升评审稿前 |
| `040D-Q2` | 附件下载缓存配额上限、受控附件内容 DLP 覆盖范围与病毒扫描接入要求 | 安全合规组 / 平台组 | Stage 3 建包前 |
