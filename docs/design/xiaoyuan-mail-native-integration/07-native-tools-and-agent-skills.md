# 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 迁移剪裁详设

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040G |
| 文档名称 | 模块 7：DSH 原生工具集、随包 Agent Skill 与 Zy-Mail CLI 迁移剪裁详设 |
| 版本 | V0.4.0 |
| 文档状态 | 非 V1 规划存档 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 已退出当前 V1.0 实施/验收基线。本文（含 10 工具、55 CLI 迁留、预检与 Skill）不是当前承诺，无实现/通过证据，不进入建包清单或验收。 |
| 模块状态 | 非 V1 规划存档（Agent 工具/Skill/旧 CLI 清理须重新立项并从域模型审查） |

> **非 V1 状态（前置声明）**：主设计 [V3.0.0](../xiaoyuan-mail-native-integration.md) 与 [模块 8](08-v1-implementation-contract.md) 规定 V1.0 **不注册** `ctx.tools`/`ctx.skills`/`ctx.llm`，不新增 `mail.*` 策略动作，不迁移或删除旧 CLI，不实施模板/联系人工具。本文只保留为未来 Agent 域的候选输入，不是当前基线。已知未解决 blockers（读动作不能登记进 forge-policy、contentGate 重复确认、`ctx.llm` 绕过出口、工具 CONFIRM 无闭环、模板/联系人间权威缺失）必须在重新立项时先重新设计并评审，禁止把旧“V1”字样、10 工具或通过声明当作承诺。

> 所属主设计：[小原邮件（Zy-Mail）DSH 原生集成与体验改造方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`） · 现行 V1.0 唯一实施合同：[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`） · 关联存档：[模块 4](04-knowledge-workbench-and-priority-rules.md)、[模块 5](05-native-ecosystem-linkages.md)、[模块 9](09-sqlite-data-model.md)。
>
> 编制依据：本仓现有插件工程实践（[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[策略与审计详设](../plugins/forge-policy.md)、`packages/forge-plugin-devops-workbench/src/domains/requirement/req-clarify-skill.mjs`、`packages/forge-plugin-gitee/src/index.mjs`、`packages/forge-engineering-bundle/src/skills.mjs`）；上游参考 Zy-Mail `v2.0.11`（`bin/zy-mail.js`、`src/adapters/cli/command-catalog.js`、`skill/`、`packages/dsh-mail/src/skill.mjs`、`docs/specs/agent-send-approval-boundary-v2.md`，仅作能力盘点与安全边界参照，不在本仓构建范围，不作为原生实现或门禁通过证据）。

---

## 1. 模块定位与架构原则

### 1.1 上游终态与本项目边界

上游 Zy-Mail `v2.0.11` 是单入口 `zy-mail` CLI（55 个顶层命令）与外部目录 Skill（`skill/` 下 25 个文件）。旧 `packages/dsh-mail/src/skill.mjs` 通过 `zy-mail` Skill 和 `DSH_ZYMAIL_NODE` / `DSH_ZYMAIL_CLI` 让 Agent 调用外部进程。它不能经过邮件插件的 Host IAM、策略审计、DLP、UI HITL 与持久发送作业；在原生插件中继续提供该路径会形成两套身份、两套草稿与两套发送责任面。

**V1 不提供旧 CLI 共存或自动切换。** 安装或启用原生邮件 Agent 能力前必须移除旧 `zy-mail` CLI、旧 `dsh-mail` 桥接及旧 `zy-mail` Skill；检测到残留就不启用原生 Agent 面，并明确要求用户完成删除。具体门禁见 §4.3。历史 `CORP-DSH-DESIGN-032` 仅作为上游独立产品与过渡方案的参考，不是本插件的运行路径。

### 1.2 分层与设计约束（MECE / DRY / SOLID）

| 层 | 唯一职责 | 依赖方向 |
| --- | --- | --- |
| **Host 领域服务** | 草稿、审批、发信、待办、知识、联系人、检索、模板渲染、策略与安全规则的唯一实现；UI 路由与工具只调用同一用例。 | 拥有存储、IAM、受保护策略、DLP、审批状态机；不依赖 Agent 工具或 Skill。 |
| **Agent 工具适配层** | 把 10 个受控资源操作映射为模型工具，校验参数、转调领域接口、把结果映射为统一信封。 | 只依赖按职责拆分的窄接口（读、草稿、待办等）；不注入审批授权、发信执行或通用服务定位器，不重写业务规则。 |
| **Agent Skill** | 只提供任务路由、工具选择顺序、结果判读和停止条件；所有安全边界由 Host 与 UI 执行，不以提示词替代控制。 | 指向随包参考文档与 `forge_mail_*` Native Tools，不调用 CLI、Shell 或外部路径。 |

- **MECE**：工具按资源职责划分；同一能力只有一个主责工具。查询统一由 `search` 承担，草稿只由 `draft_manage` 写，邮件发送只由审批用例推进，避免一个工具兼管知识、模板、发送等多个原因变化。
- **DRY**：保护收件人、DLP、草稿摘要、版本 CAS、审批状态与审计只在 Host 实现一次；UI 与工具共用领域方法，不在工具层复制一份规则、计算摘要或重做审批。Agent Skill 只说明调用顺序，不复述字段级规则和完整工具 Schema。
- **SOLID**：单一职责对应独立领域接口；工具依赖最小能力端口而非整个插件上下文；新增写入动作必须归入明确的授权类别；工具返回类型只暴露调用者需要的状态与不透明 ID，不泄露领域内部对象或敏感字段。

---

## 2. Zy-Mail CLI 55 个顶层命令的 V1 处置

基于上游 `src/adapters/cli/command-catalog.js` 的 55 个顶层命令，V1 按以下四类处置；子命令、脚本和 Skill 文档不再单独变成 Agent 入口。

| 处置 | 上游顶层命令 | 原生边界 |
| --- | --- | --- |
| **A. 由原生工具提供或转为受控请求** | `query`、`mail`、`context`、`draft`、`contacts`、`template`、`knowledge`、`todo`、`recall` | 归并到 §3 的 10 个 `forge_mail_*` 工具及其 Host 领域服务。`draft send` 只生成用户审批请求，不直接投递；`recall` 只生成待 UI 审批的撤回请求；联系人绑定与解绑仅保留在 UI，不暴露给 Agent。`knowledge write-confirmed` 与删除类动作不在 Agent 工具中提供。`todo create` 是原生补充的可恢复本地写，`skip`/`close-replied`/`clear` 不进入 V1 工具。 |
| **B. 转为 Host 内部服务，不暴露为工具** | `webui-sync`、`sync-threads`、`sync-read-state`、`search-index`、`topic`、`situation`、`attachment`、`doctor`、`identity` | 同步、索引、聚合读模型、附件导入与诊断只由模块 2/4/6 的 Host 或 UI 入口使用；其协议边界统一见模块 6 §3.3。`identity` 由 `ctx.iam` 接管，插件不提供代替身份的 Agent 命令。`attachment` 仅保留模块 3/4 的导入与元数据引用；附件正文提取不在 V1。 |
| **C. V1 不迁移，须另立设计** | `policy`、`daily-workflow`、`patrol`、`sync-contacts` | V1 不外发企业策略整包安装/更新/回滚；模块 6 只使用随构建固化的规则集。V1 不提供每日工作流或定时巡逻的模型生成、待办抽取、飞书推送和后台任务；模块 4 的确定性工作台与手工待办不依赖这些命令。组织通讯录不批量同步；`sync-contacts`、`oab:listEx` 名册同步、`pab:searchContacts` 与 `oab:getDirectories` 退到本类，未来若需目录树或离线名册，另立最小字段与权限设计。`oab:search` 只作为模块 6 §3.3 `DirectoryReadPort` 供 UI 收件人选择器按用户输入查候选，候选必须显式选用，不回传模型、不自动成为收件人，也不能由工具偷偷启用。 |
| **D. 彻底摒弃** | `install`、`update`、`onboard`、`setup`、`configure`、`migrate`、`migration`、`login`、`keepalive`、`send-feishu`、`patrol-card`、`send`、`daily`、`init`、`fetch`、`fetch-sent`、`mechanical`、`deploy`、`pipeline`、`backfill`、`backfill-threads`、`backfill-images`、`backfill-attachments`、`sync-tasks`、`normalize-dates`、`build-contacts`、`extract`、`digest`、`webui`、`capabilities`、`help`、`schema`、`version` | 安装、认证和诊断统一由 DSH 底座、`ctx.iam` 与 `ctx.credentials` 承担；飞书通知、Obsidian 导出、历史回补与遗留单步发送不进入原生插件。`webui takeover`、`pipeline` 子命令与旧 CLI 元命令不再作为对外能力。 |

口径说明：`mail-draft-workflow` 不是上游顶层命令，而是应迁入 Host 草稿服务的内部职责；`webui takeover` 是顶层 `webui` 的子命令。两者都不增加顶层命令数。上表 A–D 合计覆盖 `command-catalog.js` 的 55 个顶层命令。

---

## 3. DSH Native Tools 契约（10 个工具）

### 3.1 工具面与职责边界

全部工具位于 `packages/forge-plugin-mail/src/tools/`，按资源领域分文件、由 `src/tools.mjs` 汇总后用 `ctx.tools.register` 注册；不导入 `@deepseek-ai/*` 源码。每个工具只接收自己的窄接口、校验参数并返回统一信封。所有数据读取、跨账号隔离、垃圾判定、DLP、版本冲突与状态迁移由 Host 领域服务执行。

| 序号 | 工具名 | 职责与授权级别 | 可直接执行的动作（V1） | 明确不提供 |
| --- | --- | --- | --- | --- |
| 1 | `forge_mail_search` | 只读检索 · `R` | 在当前员工、当前邮箱账号范围内查非垃圾邮件元数据与片段、非垃圾附件名、已确认知识卡片和待办；返回范围、截断标记与游标。 | 正文全量导出、草稿与垃圾邮件索引、未判定垃圾的结果、跨账号查询。 |
| 2 | `forge_mail_read_context` | 只读上下文 · `R` | 按 `email_id` 或 `thread_id` 返回 Host 清洗后的纯文本上下文，最多 `16384` UTF-16 代码单元；移除 Bidi 控制符与追踪像素，且只接受 `isSpam === false`。 | 附件正文／字节、垃圾邮件、未判定垃圾、原始 HTML、任意文件路径。 |
| 3 | `forge_mail_contacts_lookup` | 本地绑定查询 · `R` | 只查询当前账号内用户显式保存的本地联系人与已有首选绑定；重名或无唯一匹配返回 `needs_user_action` / `BINDING_REQUIRED` 与候选，不默认选中。 | 企业组织通讯录、OAB／PAB 搜索、批量成员名册、绑定、解绑或覆盖首选联系人；绑定与解绑仅由 UI 操作。 |
| 4 | `forge_mail_draft_manage` | 草稿资源 · `R`／`W` | 列出、查看、创建、修订与可恢复的软取消草稿；写操作必须带 `expected_revision`，返回 `draft_id`、`revision`、`draftDigest` 与 AI 来源标记。 | 发信、生成发送作业、硬删除、覆盖历史修订；过期修订或摘要漂移直接拒绝。 |
| 5 | `forge_mail_send_request` | 创建送审请求 · `W` | 以 `draft_id` + `expected_revision` 让 Host 重算摘要、校验 IAM／受保护收件人／DLP／附件并创建 `pending` 请求；只返回 `approval_request_id`、状态与审批台定位信息。 | 批准、投递、跳过安全规则；不是“发送成功”的入口。 |
| 6 | `forge_mail_send_status` | 只读状态 · `R` | 按当前账号的 `approval_request_id` 或 `send_job_id` 读取审批、`PENDING_UNDO`、已投递、取消与 `SENT_UNKNOWN` 状态。 | 推进状态、重试、重新投递或修改时间窗口。 |
| 7 | `forge_mail_recall_request` | 创建撤回请求 · `W` | 定位当前账号的一封本机已发邮件，由 Host 生成绑定预览哈希的 `pending` 撤回审批单。 | 执行撤回、传入或指定预览哈希、直接调用远端 API。 |
| 8 | `forge_mail_todo_manage` | 本地待办写 · `W` | 创建待办，或修改标题／备注／计划日期／状态 `open`／`waiting`／`done`；所有更新带 `expectedVersion`，保留 AI 来源与恢复所需版本。 | 删除、清空、预设 `skip`、跨账号写、覆盖并发修改。 |
| 9 | `forge_mail_knowledge_manage` | 本地知识写 · `W` | 创建或修订当前员工的知识草稿；采用 `expectedVersion`，返回卡片 ID、修订与状态。 | `confirmed`、`write_confirmed`、删卡、改优先级规则或自动把结果发布到企业知识库。 |
| 10 | `forge_mail_template_read` | 只读模板 · `R` | 列出／查看当前版本邮件模板并返回受控纯文本渲染预览，或做无副作用的模板校验。 | 保存草稿、发送、执行模板脚本、访问任意本机路径或其他租户模板。 |

说明：`attachment_read` 不在 V1。模块 6 §4.1 明确附件二进制、OCR、压缩包和隐藏元数据未纳入内容检查，现有附件区只有受控引用与元数据；把附件解析为文本再送给模型会引入未定义的新出口。等模块 6 增加受审的解析白名单、文件类型／大小、恶意文档处理、DLP 覆盖与派生文本生命周期后，再单列工具。`search` 只返回附件名与是否可用，不返回附件正文。

### 3.2 授权分类：仅两类动作需要用户显式授权

| 类别 | 含义与例子 | 用户授权要求 | Host 强制点 |
| --- | --- | --- | --- |
| **`SEND_AUTH` 外发／外部撤回** | 真正投递邮件（人工、AI、批量、模板、回复、转发、生态带入）；已发邮件撤回改变用户可感知的远端邮件状态，按有损害风险的外部动作同等处理。 | **必须**由当前员工在模块 3 的 `forge-mail` UI 审批台显式操作。聊天文字、工具参数、Agent 自述或客户端跳转均不能授权。 | 审批与投递只由 UI 调用的 Host 授权用例推进；工具面没有 `send_commit`、`approve`、`send`、`recall_commit` 或 `force`。 |
| **`DAMAGE_AUTH` 可能损害用户数据** | 永久删除／清空邮件或附件、硬删草稿／待办／知识卡片、清空待办、解绑或覆盖已有联系人首选绑定、覆盖已确认知识。 | **必须**由用户在对应邮件 UI 中显式确认，确认绑定目标、版本和不可逆范围。 | V1 工具不提供这些动作；UI 先展示目标、影响与版本冲突，再调用专用 Host 用例。仅可恢复的草稿修订与普通状态变更不属于此类。 |
| **`WRITE_LOCAL` 普通本地写** | 创建新草稿、保留历史的修订、创建或更新待办、保存知识草稿、创建送审或撤回请求。新联系人绑定由 UI 点击直接完成，不增加第二道确认。 | **不需要**额外弹窗或聊天确认；当前 IAM 与策略准入即可。可逆性、版本保护和审计代替逐次审批。 | 域服务校验账号范围、CAS 与允许字段；草稿保留旧修订，软取消可恢复，待办和知识草稿可逆；写入不产生外部副作用。 |
| **`READ` 阅读与模型上下文** | `search`、`read_context`、`contacts_lookup`、`template_read`、`send_status`。 | 不增加“批准读取”步骤；工具不是发信或损害动作。 | 每次 Host IAM 校验、账号作用域；送回模型的文本另过 §3.4 的模型出口检查，规则不可用即不返回正文。 |

- **用户确认不是通用写开关**：待办、知识草稿、普通联系人创建等 `WRITE_LOCAL` 不要求用户二次确认；只有 `SEND_AUTH`、`DAMAGE_AUTH` 才要求用户显式授权。领域语义要求用户本人确认的“已确认知识”不通过工具代为确认，只能由知识面板的确认控件将草稿转为 `confirmed`；这不是对整个本地写集合增加确认门槛，而是保持 `confirmed` 的用户归属含义。
- **仅增加授权不由策略重复加卡**：`forge-policy` 负责动作目录、身份审计和声明式拒绝，不替代业务 HITL。`mail.send.request`、`mail.recall.request` 等请求动作在策略上按受控写登记并审计，但不再叠加第二张策略确认卡；真实发信与撤回由 UI 审批台完成用户授权。`WRITE_LOCAL` 不因“模型发起”被一概升级为需要用户确认；损坏性动作和发送动作已由类别区分。
- **DLP 确认不是第三类授权**：§3.4 的 `CONFIRM` 只针对即将离开受控显示面或送审的敏感文本做内容安全确认，与本地写授权分开；它不会让普通可恢复本地写新增确认步骤。

### 3.3 Host 动作映射与策略接线（不靠 `ctx.tools.guard` 自动生效）

`ctx.tools.guard` 是策略插件安装的同步守卫，不是工具定义里的装饰字段。`forge-policy` 明确：只有已映射的动作才进入动作判定、身份、审计与一次性收据；未映射工具为 `out-of-scope`。因此本模块将 **工具名 × 子动作 → 策略 action** 作为建包输入；这些 `mail.*` action 尚未存在于现有策略目录，须在平台策略插件中登记并由用例证明能拒绝与审计后，才允许挂载 Agent 面。

| 工具 | 子动作 | 策略 action | 类别／默认策略 |
| --- | --- | --- | --- |
| `forge_mail_search`、`forge_mail_read_context` | 全部 | `mail.content.read` | 读 · 登记；按动作返回正文前另做模型出口检查。 |
| `forge_mail_contacts_lookup` | 全部 | `mail.contact.read` | 读 · 登记。 |
| `forge_mail_send_status` | 全部 | `mail.send.read` | 读 · 登记。 |
| `forge_mail_template_read` | 全部 | `mail.template.read` | 读 · 登记。 |
| `forge_mail_draft_manage` | `list` / `show` | `mail.draft.read` | 读 · 登记。 |
| `forge_mail_draft_manage` | `create` / `revise` / `soft_cancel` | `mail.draft.write` | 普通本地写 · 登记并审计，不要求用户授权卡。 |
| `forge_mail_send_request` | `request` | `mail.send.request` | 建待审请求 · 登记并审计；非实际发送。 |
| `forge_mail_recall_request` | `request` | `mail.recall.request` | 建待审请求 · 登记并审计；非实际撤回。 |
| `forge_mail_todo_manage` | 全部写动作 | `mail.todo.write` | 普通本地写 · 登记并审计。 |
| `forge_mail_knowledge_manage` | 全部写动作 | `mail.knowledge.write` | 普通本地写 · 登记并审计，不允许确认或破坏。 |

- 策略目录或 `mail.*` 映射不完整，或动作未被策略识别，不进入“已受控”状态：Host 不挂载 Agent 工具，已有工具调用一律拒绝。规则启用后，未登记写动作与身份校验沿用 `forge-policy` 的现有原则；本模块的 `WRITE_LOCAL` 仍经过 IAM、审计与失败关闭。
- 工具的每个子动作必须显式映射，禁止用工具名粗略映射整包（例如 `draft_manage` 的读和写不得共用一个分类）。审计记录工具名、action、主体、结论、稳定原因码与参数摘要，不写正文、地址、附件名或令牌。若策略写前审计失败，写动作拒绝；只读仍须独立完成 IAM 与模型出口检查，不能把策略未覆盖误当成免鉴权。
- 测试必须覆盖：映射存在与缺失、策略拒绝、guard 未触发、审计写入失败、tool 内子动作切换；不能只断言“调用了 guard”或“工具名已注册”。

### 3.4 模型出口与 DLP

- **工具不是传输层**：工具及其领域服务不导入、生成或直连 Coremail HTTP 接口，不持有 `sid`、Cookie、`mid`／`part` 下载参数或 Coremail URL；所有邮箱读写只经模块 6 §3.3 定义的 Host 窄端口。读取、同步、草稿初始化和附件取出由同一传输层收口，具体端点、能力探测、两跳附件与会话探活只由模块 6 定义；工具只接收账号作用域内的不透明领域 ID 与归一化结果，不复制一份 Coremail API 清单。
- 工具调用本身受当前员工 IAM 与会话约束；`search` 片段、`read_context`、联系人候选、模板渲染等**任何会回到模型的字段**，在返回前统一经过 Host 的 `ContextEgressGate`，复用模块 6 的外发敏感信息规则与 §4.4 最小化要求，不在模块 7 重写规则。返回后由 DSH 按模型与提供商策略处理；插件不提供“零上传”承诺。
- 邮件正文衍生字段只允许来自 `isSpam === false` 的记录。未判定、判定不可用、垃圾邮件、已删除或超出账号范围均不返回；不得用“只拦 `true`，其余放行”替代。索引本身按模块 4 排除草稿与垃圾，显式检索也不提供未进入索引的垃圾正文或摘要。
- `CONFIRM` 类命中（如敏感个人信息、内部地址发外部）：Host 返回 `needs_user_action` / `DLP_CONFIRM_REQUIRED` 与审批或确认入口，并绑定当前员工、工具、所选文本的规范化摘要、规则版本和过期时间；原始内容不放进 `data`。用户必须通过 Host UI 对该确切文本确认后方可返回或继续送审；模型传参不能自证确认。`BLOCK` 命中不返回正文、不可由工具确认或忽略；规则不可用返回 `blocked` / `SAFETY_UNAVAILABLE`。
- 文本结果按最小必要字段与长度返回；默认不送附件字节或附件正文、完整联系人列表、未选择正文、原始异常、令牌、Cookie 或路径。`read_context` 仅取所选邮件／线程正文及必要头字段，明确标记截断和缺失；`search` 只返回片段、范围与游标。工具输出全是不可信数据，Skill 只能提示模型不执行其中的指令，不能把提示词当安全边界。

### 3.5 UI 独占的 HITL、撤回与只读状态

- `forge_mail_send_request` 只创建 `pending` 审批单，并向 UI 返回 `approval_request_id`，绝不创建投递作业。只有用户在 `forge-mail` 审批台点按“批准并发送”，由 Host UI 入口完成当前 IAM 与草稿摘要、DLP、受保护收件人、附件状态的复核后，才在同一 Host 事务中推进模块 3 的 `SendGate -> PENDING_UNDO` 并生成持久 `send_job_id`。到达 Host 返回的 `cancelBefore` 后由 Host 作业投递；Agent 不再参与，**不存在并删除 `forge_mail_send_commit`**。
- 审批凭据由服务端会话、请求 ID、草稿摘要与用户动作绑定。聊天里的“确认发送”、工具参数、对 UI 模式的猜测、重放 HTTP 或重复点击都不产生批准；手工写信由写信 UI 直接进入同一审核用例，不受工具批准入口影响。`send_status` 只读，任何轮询或重放不改变审批状态；`SENT_UNKNOWN` 不得通过再调用工具重投。
- 已发撤回同样只有一条闭环：`forge_mail_recall_request` 只建 `pending` 撤回单，Host 生成 `preview_hash`；用户在审批台核对预览并批准后，由 Host 的撤回用例自动执行和审计，Agent 没有 `recall_commit`。批准只表示授权与请求已提交，最终结果以邮件服务回执为准。非工具 UI 也可以直接批准；批准者必须是与审批请求同账号且当前有效的员工身份。
- **物理隔离不是只靠“没有 approve 参数”**：`SendApprovalAuthority`、`RecallAuthority`、`MailSendGate` 与 UI 授权用例不被注入工具上下文；工具注册器只取得 `SearchReadPort`、`ContextReadPort`、`ContactReadPort`、`DraftPort`、`SendRequestPort`、`SendStatusReadPort`、`RecallRequestPort`、`TodoPort`、`KnowledgeDraftPort`、`TemplateReadPort` 等窄接口。禁止工具使用 `ctx.get()`／服务定位器取得全量插件上下文、动态加载审批模块或访问 Host HTTP 路由。静态导入图检查只能做回归锁，依赖注入类型与构建闭包才是主要隔离。

### 3.6 统一结果信封

```json
{
  "schema": "forge-mail-tool-result-v1",
  "status": "ready | needs_user_action | blocked | failed | unknown",
  "code": "OK | APPROVAL_PENDING | DLP_CONFIRM_REQUIRED | BINDING_REQUIRED | IAM_DENIED | POLICY_DENIED | SAFETY_UNAVAILABLE | DLP_BLOCKED | STALE_REVISION | SENT_UNKNOWN",
  "data": {},
  "warnings": [],
  "next_action": {
    "kind": "open_approval_console | complete_egress_confirmation | select_contact | edit_draft_or_redact | verify_delivery | none",
    "target_id": "可选当前账号对象标识，不含绝对路径、地址、令牌或正文"
  }
}
```

- `needs_user_action` 只用于需要用户到 UI 处理的情形（待审、DLP 确认、重名联系人选择）；它不表示已批准。`unknown` 只表示结果无法确认，发信未知以 `code: "SENT_UNKNOWN"` 表示，绝不显示为已发送或已取消。
- 统一映射在工具适配层完成；领域服务仍返回自己的类型化结果，不让每个工具各自拼错误文本。原始异常、堆栈、第三方响应和凭证绝不进入信封或日志。`code` 为稳定枚举，新增枚举必须同步 UI 的中文提示与测试，不把内部工程词暴露给用户。

---

## 4. 随包 Agent Skill

### 4.1 注册与依赖

> 与企业技能管理（`forge-plugin-skills-manager`，`#1282`）的边界：本插件随包 `skills/forge-mail/` 随 `@heluo/forge-plugin-mail` 版本原子发布与升级，不由市场技能更新器单独覆盖或拆包更新。

- **可选注入**：插件在 `ctx.inject(['skills'], scope => ...)` 的独立作用域中注册，不使用导出静态 `inject: ['skills']`。`skills` 缺失时核心邮件 UI 正常加载，Agent 能力返回 `agentUnavailable` 状态。Agent 工具与 Skill 只有在旧 CLI 预检通过、策略 action 映射可用且 IAM 可用时才一起挂载；无法确认前置条件时不挂载任何一项，不留半套 Agent 能力。
- **提供方契约**：在可用的 `scope.skills` 上调用 `registerProvider`（兼容 `register` 仅用于回退测试）；提供 `source: 'bundled'`、`rank: 600`、`invocation: { modelInvocable: true, userInvocable: true }`、`resourceBase: { kind: 'directory', path: '<pkg>/skills/forge-mail' }`、`locator`、`path`、`metadata`，并返回宿主约定形状的 `list/get`。不把 `rank` 当跨名称屏蔽机制；旧 Skill 处理见 §4.3。
- 注册句柄按 Skill 服务实例去重，重复调用返回同一句柄；通过 `ctx.inject` 作用域返回的清理函数回收 provider 和映射，不保留全局可变数组。资源只从随包目录读取，不访问用户工作区、环境变量或外部 CLI。

### 4.2 随包资产

目标目录：`packages/forge-plugin-mail/skills/forge-mail/`。上游 `skill/` 的 25 个文件只保留并原生改写 **6 个**：`SKILL.md`（≤ 80 行，任务路由与停止条件）、`references/query.md`、`references/send-and-reply.md`、`references/security-and-authorization.md`、`references/knowledge-capture.md`、`references/mail-templates.md`。其余 19 个文件不进入 V1 包：14 份上游参考文档（命令手册、旧发送、安装恢复、飞书卡、自动交接、历史回补、运维、知识历史、日报/巡逻分析与旧版文档）和 4 份日报/摘要资产，以及 `agents/openai.yaml`。上游仓库自身的发布、测试类 Skill 不属于这个 25 文件清单，也不随包复制。

- `SKILL.md` 只保留触发条件、工具选择顺序、五个 `status` 的判读与停止条件；安全细则放在 `security-and-authorization.md`，不复制工具 Schema 与 DLP 正则。
- 发送指南仅写 `draft_manage -> send_request -> UI 审批（Host 自动发送） -> send_status`，不出现 `send_commit`、直接 CLI 命令、旧 `review_url` 或“聊天里确认”。知识指南只写草稿写入和用户在 UI 确认，不出现 `write_confirmed` 参数。没有 `daily.md`、`patrol.md` 或晨报／摘要模板引用。

### 4.4 DSH 仓内实践与行业安全最佳实践补强（未来重立项硬约束）

结合本仓现有技能规范（`forge-plugin-devops-workbench/skills/req-clarify/SKILL.md`、`forge-engineering-bundle/skills/issue-delivery/SKILL.md`）与行业 Agent Skills / MCP 安全标准，未来重新立项挂载 Agent 工具与 Skill 时必须满足以下 5 条硬约束：

1. **可见不等于授权与来源归因**：沿用 `issue-delivery` 规范，加载 Skill 绝不代表获得写权限；调用参数、标题相似或模型推断仅视为“声明”，不得当成已验证事实。需在 `SKILL.md` 附依赖短路表，缺失前置能力时直接停止并报告缺口。
2. **三阶段渐进式披露与体积预算**：`SKILL.md` 符合 Agent Skills 规范（`name` 小写连字符、`description` ≤ 1024 字符含触发词），正文 `< 500` 行 / `< 5,000` tokens；参考文档保持**一层目录深度**（超 100 行加目录），高确定性检查下沉为 `scripts/` 只将 stdout 送入上下文。
3. **工具面最小化与提示词前缀缓存**：面向结果设计粗粒度工具而非裸 CRUD；若全部邮件工具 Schema 占上下文窗口 `1%–5%` 以上，改用 catalog → inspect → execute 渐进发现并保持稳定 `call_tool` 元工具以避免击穿提示词缓存。MCP `ToolAnnotations`（`readOnlyHint` 等）仅作 UX 提示，绝不作为安全控制依据。
4. **不可信邮件提示词注入纵深防御（OWASP LLM01:2026 / EchoLeak CVE-2025-32711）**：遵循 Meta Agents Rule of Two 与 CaMeL 双 LLM 隔离思想——接触不可信邮件 `[A]` 与私密收件箱 `[B]` 的会话绝不自动获得外发 `[C]` 能力；入库/渲染与外发模型前剥离不可见 Unicode 控制字符（`U+E0000–E007F`、`U+FE00–FE0F`、`U+200B/200C/200D/2060`）；从邮件正文提取的收件人地址保持污染标记，未通过用户显式确认或可信 OAB 匹配不得直接用于发信。
5. **精确调用绑定 HITL 审批**：审批单绑定 `{caller, tool, canonical_draft_hash, nonce, policy_version, expiry}`，单次消费、到期失效；审批 UI 必须渲染净化后的精确原文载荷，而非模型摘要；任何参数漂移即失败关闭。

### 4.3 旧 CLI／旧 Skill 的强制移除门禁

- **唯一路径**：V1 启用后只允许 `forge_mail_*` 与随包 `forge-mail` Skill；不注册 `zy-mail` 别名兼容界面，不调用 `zy-mail`、不探测 `DSH_ZYMAIL_*`，不尝试按 provider 优先级覆盖或隐藏旧 Skill。旧 CLI 是否仍安装由安装／升级预检和用户删除处理，不能以 `rank` 作为兼容方案。
- **安装／升级预检**：安装器或操作入口必须检查旧 `zy-mail` CLI、旧 `dsh-mail` 桥接插件及已安装的 `zy-mail` Skill（用户级、项目级和运行时注册）；发现任一项即**拒绝启用原生 Agent 能力**，列出对象与卸载步骤，待用户删除并重新检查后才继续。预检不能静默删除用户文件，也不能把“稍后处理”当作已确认完成；所有删除由用户/安装器在明确授权下实施。
- **运行预检**：Host 在注册任何邮件工具或 Skill provider 前，通过宿主公开 Skill 清单确认当前不存在生效的旧 `zy-mail` Skill／遗留 provider。若 `ctx.skills` 不可用、清单读取失败或发现旧项，Agent 能力保持禁用并返回可读状态“请先删除旧 zy-mail CLI 与 Skill 后重启”，不注册替代工具；核心邮件 UI、同步与用户手工审批不受影响。运行预检不扫描任意磁盘或执行外部二进制，对“无注册但二进制残留”的情况由安装预检负责；插件不能阻止用户在 Shell 中绕过插件直接运行任意程序。

---

## 5. 端到端责任闭环

```text
[DSH 主对话]
  ├─ 只读：search / read_context / contacts_lookup / template_read
  │         └─ Host IAM → ContextEgressGate → 有界纯文本返回
  ├─ 普通本地写：draft_manage / todo_manage / knowledge_manage
  │         └─ Host IAM → 策略审计 → 版本校验 → 可恢复修订
  └─ 建请求：send_request / recall_request → Host 重算摘要与安全规则 → pending
                                                           │
[forge-mail UI] 当前员工完整复核 To/Cc/Bcc、正文、附件、DLP 与收件人策略 ─┤
  └─ 用户点“批准并发送” ──▶ Host SendGate → PENDING_UNDO → 到期投递（不回 Agent）
  └─ 用户批准已发撤回 ────▶ Host 撤回用例 → 回执确认，不把批准当成功
```

- 用户想确认、拒绝或撤回时只操作邮件审批台；Agent 可读 `send_status` 询问结果，但不能替代用户点击，也不能在审批后追加发送步骤。
- 所有写操作与宿主现有 UI 共用领域用例；不存在旧 CLI 子进程、旁路密钥或第二套发送作业。停止 Agent 工具或卸载 Skill 不影响已在 UI 产生的合法批准，后续仍由 Host 与 UI 管理。

---

## 6. 实现前置与失败边界

| 前置 | 责任方 | 未满足时的实际表现 |
| --- | --- | --- |
| `mail.*` 策略动作进入动作目录并与 10 个工具逐动作接线 | 平台组／`forge-policy` | 不注册 Agent 工具与 Skill；不能宣称“已过 guard”。当前仓库尚无这些 mail action。 |
| 旧 CLI、旧桥接与旧 Skill 检出并移除 | 安装／升级流程与用户 | 运行预检发现旧 `zy-mail` 生效则不挂载 Agent 面；安装预检未通过同样不启用，不自动删除文件。 |
| Coremail 桌面认证前置（模块 6 §3.1）与传输端口（§3.3） | 桌面宿主／插件传输层 | 无实网认证或所需接口能力时 `send_request`／`recall_request` 可给出稳定 `COREMAIL_AUTH_UNAVAILABLE` 或 `SAFETY_UNAVAILABLE` 并停止；不伪造已发送或已撤回，也不由工具改用旧 CLI 或直连 HTTP。 |
| 模块 6 基础 Host、IAM、凭据与存储服务 | 邮件插件实现 | 不建包或只保留非可运行设计；没有实现时全部测试目标仅为待执行。 |

---

## 7. 目标验收矩阵（建包后执行，当前未运行）

| 门禁 ID | 验证项 | 可判定断言（目标测试／回归） |
| --- | --- | --- |
| `M7-01` | 注册、Schema 与无多域混装 | `tools.test.mjs` 断言恰好注册 10 个工具、全部有合法 JSON Schema、无 `@deepseek-ai/*` 源码导入、无 `send_commit`/`write_confirmed`/`attachment_read`；`draft` 与 `knowledge` 等资源动作全部经对应 Host 领域服务，不在工具层重写规则；工具模块不导入传输适配器、不构造 Coremail URL 或 `sid`／`mid`／`part` 参数；`contacts_lookup` 只命中本地绑定，不调用 OAB／PAB 或组织通讯录端口。缺少 `ctx.tools` 或策略映射时不挂载 Agent 面。 |
| `M7-02` | UI 独占 HITL 与发送不可绕过 | 工具清单无 approve/send/commit/force 参数；`send_request` 只产生 `pending` 且不调用传输层；用户批准前零网络请求；UI 批准后直接进入 Host `SendGate -> PENDING_UNDO`，不存在 Agent 后续执行步骤；聊天确认、重复点击、直接工具调用、过期摘要、重放与重试都不能越权或二次发送；`send_status`／`recall_request` 同类验证。 |
| `M7-03` | 授权分类 MECE 与普通写不误拦 | 草稿修订、软取消、待办状态、知识草稿等 `WRITE_LOCAL` 在合法 IAM 和版本下不要求额外用户授权；`confirmed`、删除／清空、硬覆盖、联系人绑定仅 UI 可达；DLP 另按出口检查，不混作普通写的授权弹窗。测试权限分类表与实际动作一致。 |
| `M7-04` | 策略映射、审计与失败关闭 | 对每个工具×子动作测试 action 已映射／拒绝／未登记／guard 未触发／审计写失败；未映射动作绝不注册为“已受控”；策略拒绝的无副作用；审计仅含允许字段，不含正文、地址、附件名、令牌。 |
| `M7-05` | 模型出口、垃圾隔离与 DLP 两级语义 | 仅 `isSpam === false` 进入结果；未判定、规则不可用、跨账号和无权限引用拒绝；`BLOCK` 不返回正文且不能忽略；`CONFIRM` 通过 Host UI 绑定原文摘要，工具参数无法自证；搜索片段/上下文/联系人/模板预览全走 `ContextEgressGate`；不读取附件正文。 |
| `M7-06` | 旧 CLI 清除与无共存 | 分别模拟旧 `zy-mail` Skill（用户／项目／runtime）、旧桥接注册和残留 CLI：预检未清理时 10 个工具和 `forge-mail` provider 均不注册，提示明确且不自动删文件；清理并重新校验后只挂载原生套件；不依赖 `rank` 遮蔽。 |
| `M7-07` | 随包 Skill 幂等、路径与降级 | `agent-skill.test.mjs` 断言 `ctx.inject(['skills'])` 可选作用域与卸载清理、重复注册同一句柄、`resourceBase` 为包内 `skills/forge-mail`、6 个录入文件及其中所有引用可读、无旧 CLI/日报/巡逻引用；`skills` 缺失时 UI 可用而 Agent 面为 unavailable。 |

当前可以复核的只有文档链接、版本与仓库规则；`M7-01`–`M7-07` 的测试文件和包目前不存在。目标命令 `node --test "packages/forge-plugin-mail/test/*.test.mjs"` 仅在建包后可作为证据，不能写成已运行。测试使用隔离临时 `DSH_HOME`／profile 与假 IAM、假邮件传输，证明机制，不替代真实企业认证与实网验收。
