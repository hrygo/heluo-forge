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
| 最后更新 | 2026-12-29 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-29 |
| 确认事项 | `040C-Q1`：低风险发送保持默认 `4500ms` 可撤销窗、不加额外确认页；仅命中受保护收件人或 DLP 确认规则时弹确认窗 |
| 适用范围 | `@heluo/forge-plugin-mail` 写信与发送流程 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 本地实现包与离线单测已落地（见模块 8 §10）；目标企业邮箱实机发送/撤回仍待验收。 |
| 模块状态 | 已实现（离线已验，实机待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、`@heluo/forge-core-policy` 既有内容规则引擎（经公开 `ctx.policy` 服务消费）。Stage 1 API、数据表、摘要、状态机与验收唯一以[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。

## 1. 范围与安全红线

- **Stage 1 交付范围**：纯文本新写、回复、全部回复与转发（纯文本引用）；基于 14 级多信号排序的智能收件人选择器（历史衰减、同组共现、零输入推荐、最小化 OAB 组织亲近度与显式绑定）；Host 托管草稿修订与发送锁定；用户显式点击发送；Host `SendGate` 综合校验；受保护收件人额外确认；共享引擎 DLP（经 `ctx.policy.scanContent` 公开端口）；可配置 4.5s 延迟窗口内本地取消；结果未知作业的有界只读对账。
- **留待 Stage 2–4 的能力**：富文本写信、附件上传与引用、主对话草稿交接（Stage 3）、发后撤回审批与邮件模板库（Stage 4）。
- **Host 唯一权威**：草稿修订、`draftDigest`、受保护策略版本、DLP 结果、发送确认、作业状态、取消/投递截止时间与投递结果全部由 Host 产生；Client 只展示快照并提交期望版本与 `idempotencyKey`。
- **唯一发送路径**：用户显式点击「发送」或「确认并发送」按钮 → Host `SendGate` 校验 → 创建 `mail_send_job`。`⌘Enter`/`Ctrl+Enter` **只保存草稿**，不触发发送。

## 2. 写信工作台

### 2.1 窗口形态、草稿生命周期与发送锁定

- 写信窗在 `forge-mail` 面板内支持右侧悬浮窗与全屏专注模式（`≤ 920px` 自动降级单栏）；切换形态不丢失内容，IME 合成态下不拦截快捷键。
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

### 2.3 纯文本正文与发前体验提示

- Stage 1 正文严格为纯文本，经 Unicode NFC 与 LF 行尾规范化；`Buffer.byteLength(subject, 'utf8') + Buffer.byteLength(text, 'utf8') > 262144` 时 Host 直接拒绝保存与发送。
- 主题或正文包含常见附件提示词（如「附件」「附上」「请查收」「attached」「attachment」）时，Client 仅弹出非阻塞提示「当前版本不支持附件，请核对后继续」，不作为安全放行依据。

## 3. 受保护收件人（单一本地策略）

- 面向个人的本地防误发策略：规范化邮箱在 `To`/`Cc`/`Bcc` 中精确匹配（大小写不敏感）即判定命中；仅显示名相同不触发。
- 账号首次绑定时 Host 同事务自动创建 `status = 'ready'`、`version = 1`、空名单记录；无自动过期（无 `expires_at`）。设置页经 `PUT /protected-recipients` 携带 `expectedVersion` 完整替换，审计仅记条数。记录损坏或读取失败时直接阻断发送，仅允许经 IAM 复核与显式确认后调用 `POST /protected-recipients/reset` 重建空名单。

## 4. 唯一发送闸门与单一确认入口

1. 用户点击「发送」后，Client 冻结草稿快照并提交 `POST /drafts/:id/send`（携带 `expectedRevision`、`expectedDigest`、`idempotencyKey`；该路由不接受 `confirmationId`）。
2. Host 顺序执行 IAM 复核、草稿 CAS 与锁定检查、纯文本与 `maxPayloadBytes` 字节上限校验、受保护收件人求交以及共享引擎 DLP 扫描（经 `ctx.policy.contentScanInfo()` + `ctx.policy.scanContent()`）。
3. 无需确认时，Host 同事务按 `idempotencyKey` 幂等创建 `mail_send_job` 并返回作业快照；命中 `dlp_confirm` 或 `protected_recipients` 时，Host 创建唯一 `mail_send_confirmation`（TTL 5 分钟、绑定全部版本与摘要）并返回合并后的 `challenges[]` 明细（受保护地址与 `ctx.policy.redactExcerpt` 脱敏摘录）。
4. 用户在 Host UI 单一确认面板点击「确认并发送」后，Client 调用**唯一确认建作业入口** `POST /confirmations/:id/confirm`（携带 `expectedDigest` 与 `idempotencyKey`）；Host 在单个 `BEGIN IMMEDIATE` 事务中消费该确认并创建绑定 `confirmation_id UNIQUE` 的 `mail_send_job`。任何字段变更、超时、跨账号或重复消费均返回 `CONFIRMATION_STALE`。

## 5. `SendJob`、取消窗口与结果状态展示

状态机与 UI 中文文案唯一映射遵循[模块 8 §8.3](08-v1-implementation-contract.md#83-sendjobstate规范名与-ui-中文文案唯一映射)：

- `pending_undo`（待发送，可撤销）：`mail.send.undoDelayMs > 0`（默认 `4500ms`，范围 `0–10000`）时进入，Client 仅做只读倒计时展示；点击取消调用 `POST /send-jobs/:id/cancel`，与到期领取在单事务内竞争。
- `ready`（准备投递）：领取前 Host 校验 `dispatch_before`（防休眠唤醒静默补发，超时转 `expired_unsent`）并实时复核 IAM、绑定与策略版本，不通过直接转 `failed_known`。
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
