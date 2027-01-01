# 模块 3：专注写信与发送安全（Stage 1）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040C |
| 文档名称 | 模块 3：专注写信与发送安全（Stage 1） |
| 版本 | V3.1.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-29 |
| 确认事项 | `040C-Q1`：低风险发送保持默认 `4500ms` 可撤销窗、不加额外确认页；仅命中受保护收件人或 DLP 确认规则时弹确认窗 |
| 适用范围 | `@heluo/forge-plugin-mail` 写信与发送流程 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 本地实现包、富文本与草稿附件撰写工作台及离线单测已落地（见模块 8 §10）；目标企业邮箱实机发送/附件上传/撤回仍待验收。 |
| 模块状态 | 已实现（离线已验，实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、`@heluo/forge-core-policy` 既有内容规则引擎（经公开 `ctx.policy` 服务消费）。Stage 1 API、数据表、摘要、状态机与验收唯一以[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。

## 1. 范围与安全红线

- **交付范围**：安全 HTML 富文本与纯文本双模新写、回复、全部回复与转发（支持携带原邮件 `clean` 非内联附件）；基于 14 级多信号排序的智能收件人选择器（历史衰减、同组共现、零输入推荐、最小化 OAB 组织亲近度与显式绑定）；Host 托管草稿修订、本地草稿切换与发送锁定；本地及转发附件暂存（单封 `<= 20` 个、单文件与总体积 `<= 25 MB`，SQLite `mail_draft_attachment` 原子暂存并绑定 `draftDigest` SHA-256）；用户显式点击发送；Host `SendGate` 综合校验；受保护收件人额外确认；共享引擎 DLP（经 `ctx.policy.scanContent` 公开端口扫描主题、纯文本、净化 HTML、附件名与 UTF-8 可读附件正文）；可配置 4.5s 延迟窗口内本地取消；结果未知作业的有界只读对账。
- **留待后续阶段与独立跟踪的能力**：主对话草稿交接与深度跨模块工作流（Stage 3）、本机静默流式附件归档存储（跟踪 `#1408`）。
- **Host 唯一权威**：草稿修订、`draftDigest`、受保护策略版本、DLP 结果、发送确认、作业状态、取消/投递截止时间与投递结果全部由 Host 产生；Client 只展示快照并提交期望版本与 `idempotencyKey`。
- **唯一发送路径**：用户显式点击「发送」或「确认并发送」按钮 → Host `SendGate` 校验 → 创建 `mail_send_job`。`⌘Enter`/`Ctrl+Enter` **只保存草稿**，不触发发送。

## 2. 写信工作台

### 2.1 窗口形态、草稿生命周期与发送锁定

- 写信窗在 `forge-mail` 面板内提供 `780×700` 居中撰写工作台，支持「本地草稿」内联切换器、全屏与「专注模式」（Zen Mode，`≤ 920px` 自动降级单栏）；切换形态不丢失内容，IME 合成态下不拦截快捷键。
- 写信工具栏与提效组件对齐小原 Mail App：主题快捷标签（`【通知】`/`【汇报】`/`【会议】`/`【请批示】`/`【提醒】`/`【加急】`）与一键清除、分类可视「办公模板画廊」（`ComposeTemplateGallery`，经 `/templates/apply` `mode: 'preview'` 实时预览并区分「插入片段」与「替换正文」）、分类常用语浮层、快捷键 `?` 浮层以及「发后追踪回执」选项。
- 「发送」按钮默认不获初始焦点，不绑定 `Enter`/`⌘Enter`/`Ctrl+Enter`；`Esc` 严格按[模块 1 §5.2](01-dsh-shell-tokens-and-navigation.md#52-快捷键stage-1-唯一列表) 顺序收口。
- Host 通过 `POST /drafts`（`kind: "new" | "reply" | "reply_all" | "forward"`）创建草稿；停顿 `1000ms` 后携带 `expectedRevision` 串行自动保存。版本冲突（`STALE_REVISION`）时保留用户本地文本供复制或重载，不强行覆盖。
- **草稿发送锁定**：一旦草稿存在处于 `pending_undo | ready | sending | sent | failed_known | sent_unknown` 的发送作业，Host 锁定该草稿，拒绝任何 `PATCH /drafts/:id` 或 `POST /drafts/:id/cancel`；仅当作业转为 `cancelled` 或 `expired_unsent` 时自动解锁。
- **垃圾态写信边界**：`spam_state === 'spam'` 的邮件禁止创建回复/转发草稿；`spam_state === 'unknown'` 的邮件允许用户在显式「未判级」警示下手动发起回复/转发，但其地址不进入收件人历史提取。

### 2.2 邮件头与智能收件人选择器（`RecipientPicker.tsx`）

- 发件人固定为当前 IAM 绑定邮箱且只读；`To` 至少填写一个合法地址，`Cc`/`Bcc` 可折叠；`Bcc` 仅在可编辑态向当前用户展示，不进入日志或通知。支持智能候选点选与手工键入完整邮箱（逗号/分号/换行分隔）。
- **零输入推荐与 14 级排序检索**：聚焦或按 `ArrowDown` 且输入为空时调用 `GET /contacts/suggest?query=&limit=8&context=...`（`100ms` 防抖）；输入关键词以 `180ms` 防抖调用 `limit=12`。前端直接渲染 Host 返回的 `candidates[]` 与 `highlightRanges`（排序算法与对象 Schema 见[模块 8 §5.3、§7.3](08-v1-implementation-contract.md#53-get-contactssuggest-候选对象-schema)）。
- **徽标、跨栏提示与重名消歧**：按 Host 返回字段渲染 `已绑定` / `常同组` / `常用` 与组织关系徽标（无 OAB 缓存时省略组织徽标）；对已存在于任一栏的地址标注跨栏状态；已选 chip 遇同名不同邮箱时展示 Host 提供的 `disambiguationLabel`（末级部门或邮箱前缀）；下拉面板预留 IME 候选框避让偏移。
- **显式绑定管理**：用户可在设置页或重名消歧后经 `GET/PUT/DELETE /contact-bindings` 维护当前账号的首选姓名-邮箱绑定，仅作用于当前账号。
- 主题为单行纯文本并剥离控制字符；回复/全部回复/转发的纯文本引用由 Host 从本账号已读邮件构造，不拉取附件。

### 2.3 安全富文本正文、草稿附件暂存与发前体验提示

- **安全富文本编辑（`ComposeRichEditor`）**：提供紧凑富文本工具栏（撤销/重做、B/I/U/S、H2/H3、列表、引用、「更多」格式溢出菜单：内联代码/代码块/高光提示块/分割线/清除格式）、安全链接插框、`/` 斜杠命令菜单、安全粘贴与 HTML 个人签名切换；同时保留纯文本与预览模式。所有入库与外发 HTML 均在 Host 端经 `sanitizeComposeHtml`（`parse5` AST 白名单，禁用正则清洗）剥离 `<script>`、`on*` 事件、`javascript:` URL 与不安全样式，仅保留受控格式、`data-mail-block="signature|callout|quote"` 与 `class="ReferenceQuote"`。
- **本地与转发附件暂存**：支持文件选择器与全窗口拖拽遮罩上传本地附件，以及在转发/回复 `clean` 邮件时一键携带非内联原附件（`POST /drafts/:id/attachments/from-message`）。单草稿上限 `20` 个附件、普通附件单文件与总体积上限统一为 **`25 MiB`（`26,214,400` 字节）**（与 SQLite `CHECK` 和 Zy-Mail 对齐；`> 25 MB` 文件须走企业 Coremail 超大附件 / 文件中转站，属独立能力）；附件二进制以 `mail_draft_attachment.content_blob` 原子暂存并计算 `sha256`，每次增删附件均递增 `revision`、重算 `draftDigest`、自动失效已存在的 `valid` 发送确认单，并写入零文件名审计事件。
- **字节预算与发前提示**：纯文本经 Unicode NFC 与 LF 行尾规范化；`Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8') > 262144`（HTML 净化上限 `512 KB`）时 Host 直接拒绝保存与发送。主题或正文包含常见附件提示词且当前未暂存附件时，Client 弹出非阻塞提示引导上传，不作为安全放行依据。

## 3. 受保护收件人（单一本地策略）

- 面向个人的本地防误发策略：规范化邮箱在 `To`/`Cc`/`Bcc` 中精确匹配（大小写不敏感）即判定命中；仅显示名相同不触发。
- 账号首次绑定时 Host 同事务自动创建 `status = 'ready'`、`version = 1`、空名单记录；无自动过期（无 `expires_at`）。设置页经 `PUT /protected-recipients` 携带 `expectedVersion` 完整替换，审计仅记条数。记录损坏或读取失败时直接阻断发送，仅允许经 IAM 复核与显式确认后调用 `POST /protected-recipients/reset` 重建空名单。

## 4. 唯一发送闸门与单一确认入口

1. 用户点击「发送」后，Client 冻结草稿快照并提交 `POST /drafts/:id/send`（携带 `expectedRevision`、`expectedDigest`、`idempotencyKey`；该路由不接受 `confirmationId`）。
2. Host 顺序执行 IAM 复核、草稿 CAS 与锁定检查、纯文本/HTML 与附件字节上限校验、受保护收件人求交以及共享引擎 DLP 扫描（经 `ctx.policy.contentScanInfo()` + `ctx.policy.scanContent()` 覆盖 `subject`、`text`、净化 `html`、附件名 `attachment_name` 及 `<= 256 KB` UTF-8 可读附件文本 `attachment_text`）。
3. 无需确认时，Host 同事务按 `idempotencyKey` 幂等创建 `mail_send_job` 并返回作业快照；命中 `dlp_confirm` 或 `protected_recipients` 时，Host 创建唯一 `mail_send_confirmation`（TTL 5 分钟、绑定全部版本与摘要）并返回合并后的 `challenges[]` 明细（受保护地址与 `ctx.policy.redactExcerpt` 脱敏摘录）。
4. 用户在 Host UI 单一确认面板点击「确认并发送」后，Client 调用**唯一确认建作业入口** `POST /confirmations/:id/confirm`（携带 `expectedDigest` 与 `idempotencyKey`）；Host 在单个 `BEGIN IMMEDIATE` 事务中消费该确认并创建绑定 `confirmation_id UNIQUE` 的 `mail_send_job`。任何字段变更、超时、跨账号或重复消费均返回 `CONFIRMATION_STALE`。

## 5. `SendJob`、取消窗口与结果状态展示

状态机与 UI 中文文案唯一映射遵循[模块 8 §8.3](08-v1-implementation-contract.md#83-sendjobstate规范名与-ui-中文文案唯一映射)：

- `pending_undo`（待发送，可撤销）：`mail.send.undoDelayMs > 0`（默认 `4500ms`，范围 `0–10000`）时进入，Client 仅做只读倒计时展示；点击取消调用 `POST /send-jobs/:id/cancel`，与到期领取在单事务内竞争。
- `ready`（准备投递）：`undoDelayMs === 0` 时前端同样轮询终态，绝不未收敛即宣称「已发送」；领取前 Host 校验 `dispatch_before`（防休眠唤醒静默补发，超时转 `expired_unsent`）并实时复核 IAM、绑定与策略版本，不通过直接转 `failed_known`。`onConnected` 恢复暂停的未到期调度任务；发后撤回 `mail_recall_request` 使用 SQLite `v14` `'submitting'` 中间态防止并发取消与崩溃双撤回。
- `sending`（投递中）：写入唯一 `mail_send_attempt`（含 `claim_token` 与预生成 `attempt_correlation_id`）后仅调用投递端口一次；崩溃遗留 `sending` 在重启恢复时投影为 `sent_unknown`。
- `sent_unknown`（发送结果待确认）：绝不自动重投，绝不静默改为 `failed_known`；仅当传输层声明支持已发送箱关联查询时，提供「核对发送结果」按钮调用有界只读 `POST /send-jobs/:id/reconcile`，仅强证据命中才转为 `sent`。核对未收敛或不支持自动关联核对时，明确说明原因并开放经二次确认的人工处置入口（`POST /send-jobs/:id/resolve`）：`mark_sent`（人工确认已送达并关闭作业，不伪造 `mail_sent_evidence`）、`unlock_draft` / `retry_edit`（关闭作业、解锁草稿并警示重复投递风险，不自动重发）、`discard_draft`（关闭作业并取消对应本地草稿），均写入零正文审计。
- `failed_known`（发送失败，未发出）：投递前实时复核未通过或服务器明确拒收未提交；同样支持经二次确认的人工处置（`POST /send-jobs/:id/resolve`，禁止 `mark_sent`）解锁继续编辑或舍弃草稿，不会自动重发。

## 6. 失败处理、验收映射与待确认表

- 401/会话失效时立即清空内存态、停止自动保存与倒计时；403/404 不泄露跨账号存在性；`DLP_BLOCKED` 仅展示稳定类别与通用中文提示，不提供「仍然发送」；`SAFETY_UNAVAILABLE` 阻断发送。
- 验收映射[模块 8 §10](08-v1-implementation-contract.md#10-stage-1v10验收目标) 的 `V1-M1-03`、`V1-M1-04` 与 `V1-M1-06`。

### 待确认表

| 编号 | 具体问题 | 状态 / 结论 | 责任方 |
| --- | --- | --- | --- |
| `040C-Q1` | 默认撤销延迟 `4500ms` 与 `dispatch_before` 宽限窗（`cancelBefore + 60s`）及低风险发送是否加确认页 | **已闭合（2026-12-29 产品负责人确认）**：低风险发送保持默认 `4500ms` 撤销窗、不增加额外确认页（设置页支持 `0–10000ms` 调整）；仅命中受保护收件人或 DLP 确认规则时弹确认窗；`pending_undo` 撤销条使用 `role="alert"` / `aria-live="assertive"` 提升可发现性。`dispatch_before = cancelBefore + 60s` 宽限窗保持不变，低配终端休眠唤醒超时保守转 `expired_unsent`，绝不静默补发。 | DSH 平台组 / 产品负责人 |
