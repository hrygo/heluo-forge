# 模块 5：企业生态联动、发件人域名提示与主对话交接（Stage 3）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040E |
| 文档名称 | 模块 5：企业生态联动、发件人域名提示与主对话交接（Stage 3） |
| 版本 | V0.9.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 归属 Stage 3（V2.0）规划草案，依赖 Stage 1（[模块 8](08-v1-implementation-contract.md)）完成并通过 §1.1 全部立项前置门禁后方可升评审稿并建包。 |
| 模块状态 | 规划 |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、Stage 1 实施合同[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）、[DOP 工作台详设](../plugins/forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[Gitee 插件详设](../plugins/forge-gitee.md)（`CORP-DSH-DESIGN-010`）、[专家智能体插件详设](../plugins/forge-experts.md)（`CORP-DSH-DESIGN-023`）与[IAM 插件详设](../plugins/forge-iam.md)（`CORP-DSH-DESIGN-002`）。

## 1. 阶段定位与立项前置门禁

### 1.1 立项前置门禁与待解事项

本模块在 Stage 1 基础收发闭环之上，为邮件阅读提供可选的企业生态只读联动（DOP/Gitee）、本地域名范围提示及受控的 DSH 主对话草稿交接。升评审稿与实施前必须完成以下三项核验门禁：

1. **宿主主对话输入接缝核验**：在锁定 `.dsh-version` 实测 `conversation.input` 公开草稿写入接口形状、活动会话探测与降级事件，不再依赖未核验的私有属性猜测或 `032H` iframe `postMessage`。
2. **对等插件只读服务契约联审**：确认 `devopsWorkbench` 与 `gitee.read` 在目标 profile 中的公开方法签名、部分失败信封（`partialErrors`/`missing_fields`）及附件暂存复制权限。
3. **主对话交接外发 DLP 门禁**：确认交接文本在写入主对话或剪贴板前统一复用[模块 6 §4](06-security-dlp-sync-and-verification.md#4-外发内容检查复用共享引擎) 的共享内容规则引擎与 fail-closed 策略。

### 1.2 核心架构边界

- **仅走公开声明式扩展点**：可选 peer 仅经 Host `ctx.inject([...])` 绑定公开服务，Client 仅使用宿主公开 `layout.selectPanel`；严禁深导入其他插件源码、读其私有数据库或调用仅供模型使用的工具名。
- **只读取证、只填草稿**：本模块不创建/合并 PR、不写 DOP 需求、不触发云端专家、不自动发送邮件；所有带入草稿的事实与附件均须经[模块 3](03-compose-and-approval-safety-console.md) 与[模块 8](08-v1-implementation-contract.md) 的 `SendGate` 人工复核发送。
- **用户显式触发、零渲染预取**：打开邮件或渲染列表绝不预取 DOP/Gitee；仅在用户显式点击实体胶囊后发起单次只读查询。
- **严格垃圾隔离（`spam_state === 'clean'`）**：仅 `spam_state === 'clean'` 的邮件可进行实体识别、peer 联动查询与主对话交接；`spam` 与 `unknown` 邮件一律隐藏胶囊并拒绝交接。
- **Fail-Soft 局部降级**：DOP、Gitee 与主对话接缝均为可选能力，缺失、未授权或超时仅禁用对应入口，绝不阻断邮件核心读写与发信；IAM 失效则执行 fail-closed。

## 2. 正文安全实体识别与呈现

- **唯一扫描源与有界扫描**：Host 仅对已持久化 `spam_state === 'clean'` 邮件的纯文本投影执行有界前缀扫描，不在沙箱 iframe 内插脚本或读 DOM；结果渲染在阅读区主题下方的独立 React 语义栏 `.fmail-entity-shelf`。超长正文或达候选上限时提示「仅检查了前段，未列出全部」。
- **显式格式白名单**：仅识别显式 ASCII 形式——DOP 需求号 `REQ-\d{4}-\d{3,6}` 与 Gitee 显式仓库引用 `namespace/repo#\d+`。不将 `CHG-*` 误识别为 DOP 需求，不自动关联孤立 Commit Hash 或中文简称。
- **不可信外部数据呈现**：peer 返回的标题、状态、分支、仓库名与 URL 均以纯文本节点渲染，禁用 `dangerouslySetInnerHTML`；按 `account_id` 隔离短时内存投影，切邮件、切账号或来源变为非 `clean` 时立即清空。

## 3. 可选生态联动与原生主对话交接

### 3.1 DOP 只读取证与附件带入（`devopsWorkbench`）

Host 经 `ctx.inject(['devopsWorkbench'], ...)` 可选绑定公开服务：

1. **单号查验与文档清单**：点击 `查看 DOP：REQ-…` 后校验 IAM 与来源 `spam_state === 'clean'`，调用 `getRequirements({ view: 'managedByMe', search, pageNum: 1, pageSize: 20 })` 并精确匹配 `requirementId`/`requirementNo`；存在 `partialErrors` 时如实提示「结果不完整」。按需显式触发 `readRequirementDetail`、`searchRmpDocs`、`getRmpOutline`。
2. **受控附件复制**：用户点选附件后调用 `downloadRequirementAttachment`；Host 仅在服务端读取授权结果指向的普通文件，核验大小上限后复制字节至插件自有受控草稿附件区（[模块 4 §4.2](04-knowledge-workbench-and-priority-rules.md#42-受控附件中心mailattachment-maildraftattachment)），**严禁将 DOP `localPath` 传入 Client、日志、URL 或草稿**。`needsDocConvert` 为真时禁用带入并提示在 DOP 侧处理。
3. **带入回复与切换面板**：仅生成本地可编辑草稿，不修改 DOP 状态、不自动审批发送。「在 DOP 工作台中查看」仅调用 `layout.selectPanel('forge-devops-workbench')`，失败时留在邮件并提示中文原因。

### 3.2 Gitee 只读 PR／Issue 事实（`gitee.read`）

Host 经 `ctx.inject(['gitee'], ...)` 可选绑定公开服务，仅调用 `gitee.repository.read`、`gitee.issue.read`、`gitee.pr.read` 三个只读动作（不调用写入口、`forge_gitee_*` 模型工具名或本地 `gitee.delivery.judge`）：

- 严格区分 PR `iid` 与 Issue `id`，仅展示信封实际返回且未列于 `missing_fields` 的字段，缺失标注「未提供」；绝不推断 CI 通过或已上线。
- 「带入回执草稿」仅填入用户已看到的白名单事实，缺失保留「未提供」，交由用户编辑并走完整 `SendGate`。

### 3.3 原生 AI 协助与 DSH 主对话交接

- **专家委派边界**：当前不内置云端专家选择器或 `@experts` 自动委派；专家路由由 DSH 主对话自身按宿主策略承担。
- **受控主对话草稿交接合同**：用户显式点击「交给小原」/「问小原」时，Host 从用户选中的 `spam_state === 'clean'` 邮件装配有界纯文本上下文（总预算 **`16384` UTF-16 代码单元**、剥离 Bidi 控制字符、默认不含附件字节与完整联系人集）。
- **交接前共享 DLP 门禁**：文本离开邮件面板前，Host 调用[模块 6 §4](06-security-dlp-sync-and-verification.md#4-外发内容检查复用共享引擎) 共享引擎扫描；规则不可用、`ctx.policy.scanContent` 返回 `invalid`/`unavailable` 或命中 `hard` 直接拒绝且不复制到剪贴板；命中 `confirm` 须经用户在 Host UI 显式确认。
- **写入当前活动会话与剪贴板兜底**：通过后经核验的宿主主对话输入接缝写入当前活动会话草稿（不新建会话、不自动发送）；无活动会话或接缝不可用时，经用户显式确认后复制到剪贴板。主对话模型处理遵循 DSH 宿主策略，本插件不宣称“零外部上传”，也不自动回填主对话输出。

### 3.4 IAM 准入与发件人域名范围提示

- **逐动作 IAM 校验**：所有联动、附件复制、带入草稿与交接动作入口均实时校验当前员工 IAM；`getView()`/状态 SSE 仅作展示引导，不作为权限放行依据。不假定 IAM 提供按邮箱查同事组织目录的接口。
- **本地域名范围提示（非身份认证）**：Host 在 `GET /messages/:id/entities` 中自动合并随员工包下发的企业邮箱域 `plugin.mail.emailDomain`、当前绑定账号邮箱域与用户本地 `internalDomains`，与规范化 `From` 域名做精确域或 `.suffix` 子域比对。命中时归类为「企业内部」（阅读区联系人头静默展示，不打扰用户）；未命中时归类为「外部邮件」并展示提示徽标；未配置任何域或发件人域名缺失时保持静默（不输出「未识别域名（非认证结论）」标签）。该提示不验证 DMARC/发件人真伪，也不影响或绕过共享 DLP。

## 4. 失败模式、验收矩阵与待确认表

| 编号 | 验收维度 | 可判定通过标准 |
| --- | --- | --- |
| `M5-01` | 实体识别与垃圾隔离 | 仅 `spam_state === 'clean'` 纯文本投影产出 `REQ-*` 与 `ns/repo#N` 胶囊；零渲染预取；`spam`/`unknown` 不渲染、不查询、不交接 |
| `M5-02` | DOP 只读适配与附件安全 | 服务缺失不注册入口；`partialErrors` 如实提示；`localPath` 零泄露至 Client/日志；`needsDocConvert` 禁用带入；仅调用 `layout.selectPanel` |
| `M5-03` | Gitee 只读与字段诚实 | 仅调用 `gitee.read` 三只读动作；PR `iid` 与 Issue `id` 不混用；缺字段标「未提供」；带入草稿仍走 `SendGate` |
| `M5-04` | 主对话交接与 DLP 门禁 | 遵守 `16384` UTF-16、Bidi 剥离、单在途与交接前共享 DLP 校验；不新建会话、不自动发送；无会话时确认后剪贴板兜底 |
| `M5-05` | 本地域名提示与 Fail-Soft | 空/坏配置按未识别提示；逐动作 IAM 校验 fail-closed；DOP/Gitee/主对话接缝逐一故障时不阻断基础邮件功能 |

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040E-Q1` | 锁定 `.dsh-version` 下宿主主对话输入草稿写入公开接口（`conversation.input`）的精确签名与就绪事件 | 小原 Work 宿主平台组 | Stage 3 升评审稿前 |
| `040E-Q2` | `devopsWorkbench` 与 `gitee.read` 在目标企业部署中的最小授权范围与只读限流配额 | DOP / Gitee 插件组 | Stage 3 联调前 |
