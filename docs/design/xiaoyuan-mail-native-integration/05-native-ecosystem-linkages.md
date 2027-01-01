# 模块 5：企业生态联动、发件人域名提示与主对话交接（Stage 3）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040E |
| 文档名称 | 模块 5：企业生态联动、发件人域名提示与主对话交接（Stage 3） |
| 版本 | V1.1.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-01 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 安全实体货架、可选 `devopsWorkbench`/`giteeAdapter` 只读联动、发件人域名提示、默认工作区「小原邮件WS」、页内原生嵌入式伴读对话栏（含同邮件续聊、定时晨报工作区绑定与 `openTabIn` 权威 `TabId \| undefined` 契约）、`ctx.actionCards` 本地待办行动卡（`forge-mail.create-todo`）、`ask_user_question` 冷层只读歧义澄清指引、Host `ctx.officeKit.convert()` 高保真与旧版 Office（`.doc`/`.xls`/`.ppt`）预览及客户端跨插件资源协议 `dsh-resource://mail/*`（`Q6`）均已完成离线实现与单测；`Q1`（`/api/forge-iam/events` 仓库内稳定契约）、`040G-Q2/Q7`（企业预设保留 `actionCards` 与 `tool-ask-user` 且严格零授权）及 `Q8`/`Q9`（本期不立项）均已确认；目标桌面宿主实机核验（`040E-Q1`）、三端 `officeKit` 实机探针（macOS/Windows/银河麒麟）及企业真实环境 DOP/Gitee 授权范围与限流确认（`040E-Q2`）仍待完成。 |
| 模块状态 | 离线实现与单测通过（企业实机与桌面宿主待验） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、[DOP 工作台详设](../plugins/forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[Gitee 插件详设](../plugins/forge-gitee.md)（`CORP-DSH-DESIGN-010`）、[专家智能体插件详设](../plugins/forge-experts.md)（`CORP-DSH-DESIGN-023`）与[IAM 插件详设](../plugins/forge-iam.md)（`CORP-DSH-DESIGN-002`）。

## 1. 阶段定位与当前核验边界

### 1.1 当前实现与待验项

本模块为小原邮件阅读与对话协同提供可选的企业生态只读联动（DOP/Gitee）、本地域名范围提示及受控的 DSH 主对话草稿交接：

1. **已离线实现并单测覆盖**：`src/domain/entities.mjs`、`src/domain/context-egress.mjs`、`src/domain/mail-workspace.mjs`、`src/domain/action-cards.mjs`、`src/domain/office-kit-preview.mjs`、`src/routes/workspace-routes.mjs`、`src/routes/workbench-routes.mjs`、`src/routes/attachment-cache-routes.mjs`（实体货架、只读联动、默认工作区、邮件—会话续聊与高保真附件预览路由）、`src/index.mjs`（独立 `ctx.inject(['devopsWorkbench'])`、`ctx.inject(['giteeAdapter'])`、`ctx.inject(['workspaceRegistry'])`、`ctx.inject(['actionCards'])` 与 `ctx.inject(['officeKit'])` 可选注入，符合 P12 启动零阻塞）、`src/client.ts`（页内嵌入式对话槽位 `forge.mail.embedded.conversation`、`conversation.hero.workspace.mark`、`actionCards` 注册 `forge-mail.create-todo`、`handoffToSession`、`handoffToChatDraft`、`sidebar.right.pane.tab`、`conversation.composer.dock`、`openPeerPanel` 及权威 `TabId | undefined` 的 `openTabIn` 契约）、`skills/xiaoyuan-mail/references/clarification-and-action-cards.md` 以及 `MailEmbeddedChatPane.tsx`、`MailActionCardBody.tsx`、`AttachmentLightbox.tsx` 等 UI 组件均已完成离线实现与单测。
2. **待目标桌面宿主核验（`040E-Q1`）**：锁定 `.dsh-version` 的真实桌面宿主下 `conversation.input` 公开草稿写入接口形状、`conversation.content`（`variant: 'embedded'`）内嵌伴读栏视觉与交互、活动会话探测与剪贴板兜底行为尚待实机验证。
3. **待企业环境核验（`040E-Q2`）**：目标企业部署中 `devopsWorkbench` 与 `giteeAdapter` 的最小授权范围、只读限流配额及可选 DOP 附件受控带入草稿的权限边界尚待联合确认；DOP 附件受控复制在完成 `040E-Q2` 核验前保持未开放。

### 1.2 核心架构边界

- **仅走公开声明式扩展点**：可选 peer 仅经 Host 独立 `ctx.inject(['devopsWorkbench'])` 与 `ctx.inject(['giteeAdapter'])` 绑定公开服务，Client 仅使用宿主公开 `layout.selectPanel`；严禁深导入其他插件源码、读其私有数据库或调用仅供模型使用的工具名。
- **只读取证、只填草稿**：本模块不创建/合并 PR、不写 DOP 需求、不触发云端专家、不自动发送邮件；所有带入草稿的事实均须经[模块 3](03-compose-and-approval-safety-console.md) 与[模块 8](08-v1-implementation-contract.md) 的 `SendGate` 人工复核发送。
- **用户显式触发、零渲染预取**：打开邮件或渲染列表绝不预取 DOP/Gitee；仅在用户显式点击实体胶囊后发起单次只读查询。
- **严格垃圾隔离（`spam_state === 'clean'`）**：仅 `spam_state === 'clean'` 的邮件可进行实体识别、peer 联动查询与主对话交接；`spam` 与 `unknown` 邮件一律返回空实体、隐藏胶囊并拒绝交接。
- **Fail-Soft 局部降级**：DOP、Gitee 与主对话接缝均为可选能力，缺失、未授权或超时仅禁用对应入口，绝不阻断邮件核心读写与发信；IAM 失效则执行 fail-closed。

## 2. 正文安全实体识别与呈现

- **唯一扫描源与有界扫描（`src/domain/entities.mjs`）**：`GET /mail/v1/messages/:id/entities` 仅对已持久化 `spam_state === 'clean'` 邮件的纯文本投影执行有界前缀扫描（`MAX_ENTITY_SCAN_CHARS = 32768`，候选上限 `MAX_ENTITY_HITS = 12`），不在沙箱 iframe 内插脚本或读 DOM；结果渲染在阅读区独立 React 语义栏 `.fmail-entity-shelf`。超长正文或达候选上限时返回 `truncated: true` 并提示未列出全部。
- **显式格式白名单**：仅识别显式 ASCII 形式——DOP 需求号 `REQ-\d{4}-\d{3,6}`（`kind: 'dop_req'`）与 Gitee 显式仓库引用 `namespace/repo#\d+`（`kind: 'gitee_ref'`）。不将 `CHG-*` 误识别为 DOP 需求，不自动关联孤立 Commit Hash 或中文简称。
- **不可信外部数据呈现**：peer 返回的标题、状态、负责人与引用均以纯文本节点渲染，禁用 `dangerouslySetInnerHTML`；切邮件、切账号或来源变为非 `clean` 时立即清空。

## 3. 可选生态联动与原生主对话交接

### 3.1 DOP 只读取证（`devopsWorkbench`）

Host 经独立 `ctx.inject(['devopsWorkbench'], ...)` 可选绑定公开服务，`POST /mail/v1/entities/dop/lookup` 校验实时 IAM 与来源 `spam_state === 'clean'` 后调用 `lookupDopRequirement`：

1. **单号查验与详情补充**：校验 `REQ-\d{4}-\d{3,6}` 格式后调用 `getRequirements({ view: 'managedByMe', search: reqId, pageNum: 1, pageSize: 20 })` 并精确匹配 `requirementNo` / `requirementId` / `code`；存在 `readRequirementDetail` 时按 `requirementId` 补充标题、状态与负责人。
2. **白名单响应与零路径泄露**：常规查询返回 `{ found, available, reqId, title, status, owner, partialErrors, source: 'devopsWorkbench' }`（服务未就绪与无效需求编号两个早退分支不含 `source` 字段），缺失字段统一显式标为「未提供」，异常或部分失败写入 `partialErrors`；严禁向 Client、日志、URL 或草稿透出 `localPath` 或令牌。
3. **跨面板切换与审计**：查询记录零正文审计事件 `entity.dop.lookup`（仅记录 `ok` / `miss`）；跳转 DOP 工作台仅经宿主公开 `layout.selectPanel`。可选 DOP 附件受控复制带入草稿待 `040E-Q2` 核验后开放。

### 3.2 Gitee 只读 PR／Issue 事实（`giteeAdapter`）

Host 经独立 `ctx.inject(['giteeAdapter'], ...)` 可选绑定公开服务，`POST /mail/v1/entities/gitee/lookup` 校验实时 IAM 与来源 `spam_state === 'clean'` 后调用 `lookupGiteeReference`：

- 仅调用 `giteeAdapter.read('gitee.pr.read' | 'gitee.issue.read', target, { json: true })` 两个只读动作（不调用写入口、模型工具名或本地门禁判断）。
- 严格区分 PR `iid` 与 Issue `id`；`missing_fields` 列出的字段显式标为「未提供」，并如实写入 `partialErrors`，绝不推断 CI 通过或已上线。
- 查询记录零正文审计事件 `entity.gitee.lookup`（仅记录 `ok` / `miss`）；「带入回执草稿」仅填入白名单事实，交由用户编辑并走完整 `SendGate`。

### 3.3 原生 AI 协助与 DSH 主对话交接

- **专家委派边界**：当前不内置云端专家选择器或 `@experts` 自动委派；专家路由由 DSH 主对话自身按宿主策略承担。
- **默认工作区「小原邮件WS」与目录绑定（`src/domain/mail-workspace.mjs`、`src/routes/workspace-routes.mjs`）**：
  - 默认工作区标题为 `小原邮件WS`，默认目录为 `<Documents>/xiaoyuan-work/xiaoyuan-mail-ws`（不自动复制原始邮件附件到工作目录）。
  - 遵循 P12：`apply()` 与 `GET /mail/v1/workspace` 严格零写入、零建目录；仅在用户显式唤起对话、设置操作或绑定定时晨报时经 `POST /mail/v1/workspace/ensure` 惰性创建，并按账号做单飞串行化。
  - 用户在宿主侧栏自由改名时实时读取并保留用户名称；用户在侧栏删除绑定工作区后状态持久化为 `deleted_by_user`，**绝不自动重建**，仅在嵌入式伴读栏或设置页展示恢复卡片，经 `POST /mail/v1/workspace/recreate` 显式重建绑定。
  - 目录更改经宿主 `workspaceRegistry.environments.setResources` 更新（`POST /mail/v1/workspace/directory`）；`POST /mail/v1/workspace/open-directory` 仅打开服务端绑定目录并忽略客户端传入路径，定时晨报 `PUT /mail/v1/briefing/schedule` 通过 `target: { kind: 'new_once', create: { workspaceId } }` 绑定到该工作区。
- **页内原生嵌入式小原伴读栏（`MailEmbeddedChatPane.tsx`、`src/client.ts`）**：
  - `main` 槽位声明会话级子槽位 `forge.mail.embedded.conversation`（`{ kind: 'single', scope: 'session' }`），使用宿主 `renderFactorySlot('conversation.content', { variant: 'embedded', ... })` 在邮件工作台内直接渲染原生对话；`>920px` 为可拖拽侧栏（`340px–560px`），`<=920px` 为抽屉，支持会话切换、`+ 新建对话`、`↗ 全屏打开`（`uiWorkspace.openSession`）与 `✕ 收起`。
  - `embeddedChatBridge.retainSession()` **原样透传** `sessions.retain(sessionId, { source: 'forgeMail' })` 返回的原始 `SessionReference` 对象（严禁浅拷贝或包装丢弃 `.binding`），并通过 `WeakSet` 保证 `release()` 幂等单次执行；IAM 登出、切换账号或卸载组件时立即释放引用并清空状态。
  - `conversation.hero.workspace.mark` 图标严格限定于 `小原邮件WS` 绑定会话；其余工作区返回 `null`。
  - 在设置页关闭 `embeddedChatEnabled` 或宿主页内能力不可用时，`handoffToSession` 回退到在「小原邮件WS」中经 `uiWorkspace.openWorkspace` 打开会话。
- **同邮件续聊与主对话草稿交接（`src/client.ts` `handoffToSession` / `handoffToChatDraft`）**：
  - 仅 `spam_state === 'clean'` 的邮件允许通过 `mail_message_session`（`/mail/v1/workspace/sessions`）关联最近会话并自动续聊（`resumed: true`）；显式传入 `forceNewSession: true` 时调用 `sessions.create({ workspaceId })` 新建会话。
  - 草稿写入优先通过已挂载输入动作面或 `conversation.input` 公开接口（`setDraft` / `insertText` / `requestDraftInitialization({ prompt, whenDraftExists: 'append' })`）追加写入，**严禁调用 `.submit()`、`requestSubmit()` 或 `send()`**，提示语明确「仅生成草稿建议，发信须由你确认」。
  - 目标接缝不可用或无活动会话时，回退至 `navigator.clipboard.writeText(...)` 并提示用户；均不可用时返回 `'unavailable'`。
- **宿主停靠面与右栏契约**：配合 `sidebar.right.pane.tab`（右侧停靠栏，仅在面板挂载且服务就绪时注册）与 `conversation.composer.dock`（输入框上方停靠条）实现主对话与邮件面板间的往返；`openTabIn` 严格按宿主权威返回值 `TabId | undefined` 判定成功与否。
- **对话行动卡（`forge-mail.create-todo`）与只读歧义澄清（F24）**：
  - Host 通过独立 `ctx.inject(['actionCards'])` 注册 `forge-mail.create-todo`（`src/domain/action-cards.mjs`），Client 通过可选 `ctx.inject(['actionCards'])` 注册 `MailActionCardBody`（`src/ui/MailActionCardBody.tsx`）。行动卡仅在实时 IAM 通过且来源邮件为 `clean`（或无绑定邮件）时创建本地 `ai_assisted` 邮件待办；`statusFields` 严格白名单为 `['todoId', 'todoStatus']`，邮件正文、发件人、主题与 `accountHash` 不回流模型；`reconcile` 严格校验 `accountHash === live.accountHash` 并对账 `done`/`dismissed`/`deleted` 状态；遇到旧版 `zymail` 冲突或插件卸载时即时注销。
  - `ask_user_question` 仅通过冷层参考 `skills/xiaoyuan-mail/references/clarification-and-action-cards.md` 引导用于只读消歧（不改动 `SKILL.md` frontmatter，常驻上下文增量为 `0`），严禁作为发信、撤回、DLP 放行或账号归属确认入口（`040G-Q2`）。
- **宿主 `officeKit` 高保真与旧版 Office 预览（F25）**：
  - Host 通过独立 `ctx.inject(['officeKit'])` 惰性接入 `dsh-office-kit`（`src/domain/office-kit-preview.mjs`），遵循 P12 启动零探测/零转换，仅在打开 `.doc`/`.xls`/`.ppt` 或用户在 `.docx`/`.xlsx`/`.pptx` 灯箱切换「高保真版式」时按需将内存字节经 `source.read` 转换并校验 `%PDF` 魔数（上限 `25 MB`，响应关闭未写完时经 `AbortController` 取消转换，严禁拷贝附件进工作区）。
  - 响应头 `X-Fmail-Preview-Engine: office-kit` 与 `X-Fmail-Missing-Fonts` 驱动灯箱展示「高保真只读预览 · 宏已禁用」与缺字代渲染提示；引擎不可用时 OOXML 自动回退「极速结构预览」，旧版格式诚实提示使用「打开」或「另存为」。SVG/HTML 仍严格拦截。
- **出口安全门禁（`src/domain/context-egress.mjs`）**：离开邮件插件前往模型上下文或主对话草稿的文本统一经 `evaluateContextEgress` 处理：强制 `spam_state === 'clean'`、剥离 Unicode Bidi 控制字符、限定 `CONTEXT_EGRESS_MAX_UTF16 = 16384` UTF-16 代码单元（保护代理对边界并显式返回 `truncated`），并调用 `evaluateDraftDlp`（`ctx.policy.scanContent` fail-closed）；规则不可用返 `SAFETY_UNAVAILABLE`，命中阻断返 `DLP_BLOCKED`，命中确认返 `DLP_CONFIRM_REQUIRED`。

### 3.4 `dsh-resource://mail/*` 客户端跨插件资源协议（`Q6`）

Client 通过可选 `ctx.inject(['resources'], ...)` 注册只读资源协议 `protocol: 'mail'`（`src/ui/mail-resources.ts`，不写入 `package.json` `dsh.client.inject`，无该服务的最小宿主自动忽略），供其他插件 Slot 组件经 `useResource<'mail'>(uri)` 订阅实时只读快照：

- **4 类受控 URI（零 PII）**：仅接受 `dsh-resource://mail/message/<messageId>`、`dsh-resource://mail/thread/<messageId>`、`dsh-resource://mail/attachments/<messageId>` 与 `dsh-resource://mail/summary`；严格拒绝 `?`、`#`、`..`、编码斜杠（`%2f`/`%5c`）、控制字符、空白、空段与超长段（`> 128` 字符），非法 URI 以 `{ ok: false, error: { code: 'INVALID_RESOURCE_URI', ... } }` 帧返回且不抛异常。
- **数据边界与垃圾隔离**：`message` 投影仅产出纯文本正文与安全元信息，不透传原始或富文本 HTML；`spam_state !== 'clean'` 的 `message`/`thread` 强制置空 `snippet` 与 `bodyText`；`attachments` 仅含不透明元数据（`id`/`filename`/`mimeType`/`sizeBytes`/`isInline`/`cacheStatus`/`remoteDeleted`），严禁暴露磁盘路径与附件字节；`summary` 仅含计数指标与连接态，零邮箱地址与账号标识。
- **实时权威与登出即时清空**：首次与刷新读取统一经 `store.apiFetch(..., { signal })` 走 Host 实时 IAM、账号绑定与本地只读白名单门禁；支持状态变更合并刷新与快照去重，并在 `AbortSignal` 中止时释放全部监听与在途请求。鉴于 `dsh-client-resources` 收到失败帧会保留上一帧 `value`，IAM 登出、账号切换、`MAIL_NOT_BOUND` 硬不可用及组件卸载时必须主动注销 provider 以触发宿主 `detach()`，使所有订阅记录复位为 `{ status: 'none', value: undefined }`（零跨主体数据残留）。
- **已排除路线（`Q8` / `Q9`）**：经项目负责人确认（2027-01-01），不引入重型 `Typert/Remote` 流式状态通道（`Q8`，嵌入式对话复用 DSH 原生会话通道，跨插件只读状态由 `dsh-resource://mail/*` 承接）；因宿主无公开插件 OS 通知服务，系统弹窗通知（`Q9`）本期不立项。

### 3.5 IAM 准入与发件人域名范围提示

- **逐动作 IAM 校验与实时清理**：所有实体提取、联动查询与交接入口均实时校验当前员工 IAM，不依赖客户端状态作权限放行。Host 侧通过 `ctx.inject(['iam'])` 订阅 `iam.watch(controller.signal)` 异步视图流（卸载或插件释放时 `abort()`），在登出、未就绪或主体/账号变化时调用 `authController.reset('initial')` 停止 keepalive、中止后台任务并重置 transport；Client 侧通过同源只读 `EventSource('/api/forge-iam/events')` 消费与 IAM 客户端一致的视图帧（断流执行有界重连，连续失败或端点 `404` 时优雅回退至既有轮询与 `401`/`403` `IAM_DENIED` 清理），在登出或切换主体时立即清空内存快照、浏览器暂存、快捷浮窗、输入面并注销 `mail` 资源协议 provider，同时中止在途请求。经项目负责人确认（2027-01-01），`/api/forge-iam/events` 作为仓库内跨插件稳定契约维持（`Q1`）。
- **本地域名范围提示（`resolveInternalDomains` + `classifySenderDomain`）**：作为全插件单一真源，合并随员工包下发的 `plugin.mail.emailDomain`、当前绑定账号邮箱域及用户本地 `internalDomains`，与规范化 `From` 域名做精确域或 `.suffix` 子域比对：
  - `scope: 'internal'` → `label: '企业内部'`（阅读区联系人头静默展示，不打扰用户）
  - `scope: 'external'` → `label: '外部邮件'`（展示外部邮件提示徽标）
  - `scope: 'unconfigured'` → `label: ''`（未配置域或发件人域缺失时保持静默）
  该提示仅作本地域名范围参考，不代表 DMARC 或发件人真伪认证，也不绕过共享 DLP。

## 4. 失败模式、验收矩阵与待确认表

| 编号 | 验收维度 | 可判定通过标准 | 当前状态 |
| --- | --- | --- | --- |
| `M5-01` | 实体识别与垃圾隔离 | 仅 `spam_state === 'clean'` 纯文本投影产出 `REQ-*` 与 `ns/repo#N` 胶囊；有界扫描 `32768` / 上限 `12`；零渲染预取 | 离线单测通过（含 `32768` 字符扫描截断边界）；企业实机待验 |
| `M5-02` | DOP 只读适配与零泄露 | `devopsWorkbench` 缺失不阻断主流程；`partialErrors` 如实提示；`localPath` 零泄露；仅调用公开面板切换 | 离线单测通过；企业实机待验 |
| `M5-03` | Gitee 只读与字段诚实 | 仅调用 `giteeAdapter.read` 两只读动作；PR `iid` 与 Issue `id` 不混用；`missing_fields` 标「未提供」 | 离线单测通过；企业实机待验 |
| `M5-04` | 主对话交接与出口 DLP | 零 `.submit()`/`requestSubmit()`/`send()`；`16384` UTF-16、Bidi 剥离与 `ctx.policy.scanContent` fail-closed；不可用时剪贴板兜底 | 离线单测通过；桌面宿主待验 |
| `M5-05` | 本地域名提示与 Fail-Soft | `internal`/`external`/`unconfigured` 三态正确；逐动作 IAM fail-closed；peer 故障不影响核心收发信 | 离线单测通过；企业实机待验 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040E-Q1` | 锁定 `.dsh-version` 的真实桌面宿主下 `conversation.input`、`sidebar.right.pane.tab` 与 `conversation.composer.dock` 实机交互与降级核验 | 小原 Work 宿主平台组 | 真实桌面宿主验收前 |
| `040E-Q2` | `devopsWorkbench` 与 `giteeAdapter` 在目标企业部署中的最小授权范围、限流配额及 DOP 附件受控带入草稿的权限契约 | DOP / Gitee 插件组 | 开放 DOP 附件带入及企业联调前 |
