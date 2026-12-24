# 模块 6：安全、同步与传输（V1.0）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040F |
| 文档名称 | 模块 6：安全、同步与传输（V1.0） |
| 版本 | V3.0.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前无实现包、宿主认证桥或测试执行结果；本文为待建包安全与传输目标，不构成实测证据。 |
| 模块状态 | V1 核心模块：规划（待建包实现；非插件实现） |

> **文档关系**：所属主设计[小原邮件 DSH 原生集成方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）；V1.0 API、SQLite DDL、状态机与验收唯一以[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）为准。

## 1. 安全红线与 V1.0 边界

1. **Host 唯一权威**：Host 唯一产生并持久化 IAM 准入、账号作用域、草稿、垃圾状态、DLP 判定、受保护策略、发送确认、发送作业、对账证据与零正文审计；Client 不裁决任何安全状态。
2. **失败关闭而非猜测**：当规则不可用、扫描不完整、策略损坏或身份/会话失效时，Host 直接拒绝请求，并严格区分权限失败、内容阻断与结果未知。
3. **最小数据面**：Client 不接触凭据、服务器原始响应或任意下载 URL；日志与审计绝不记录正文、主题、邮箱地址、文件名或文件夹名。V1.0 不接入 `ctx.llm`，不向任何模型发送邮件内容。
4. **单次受控投递**：真实投递只能由 Host 后台作业经 M0 宿主认证桥与 `DeliveryPort` 发起一次；遇到超时或结果未知绝不自动重投。未建包或未通过 M0 前仅允许运行离线虚拟传输测试。
5. **复用共享内容引擎**：插件只导入 `@heluo/forge-core-policy` 既有导出（`compileContentRules`、`scanPayloads`、`digestContent`、`redactExcerpt`、`MAX_PAYLOAD_BYTES`），不复制正则或严重度表，不修改该包，也不在 V1.0 登记任何 `mail.*` 策略动作或工具。

## 2. 身份、凭据与本地数据生命周期

### 2.1 Host 路由与逐请求 IAM 校验

- **固定路由面**：Client 只访问[模块 8](08-v1-implementation-contract.md) §5 列出的 `/mail/v1` 路由，通过宿主公开 `ctx.webServer.register` 与 Connection 准入注册；不复用 `032C` 的 `/api/dsh-mail/app/*`、`dsh-host.js`、`api-session.<shellId>.json` 或 `lifetime.signal`。未在模块 8 登记的路由一律不注册。
- **逐请求校验**：Host 在处理列表、读信、同步、草稿、发送、取消、确认、对账与受保护名单请求前，均调用公开 IAM 接口核验当前员工身份与账号绑定。页面已打开、Client 自报账号、缓存身份、邮件 `From` 或显示名均不能替代实时 IAM 校验；系统绝不从邮箱地址或本地目录名推断员工身份。
- **失权清理**：未登录、令牌过期、刷新失败或 IAM 不可用时，Host 拒绝请求且不返回正文或可执行句柄；Client 立即清空内存中的邮件与敏感状态、停止倒计时并引导重新认证。系统不持久化“已授权”布尔值；IAM 失效期间本地未发送草稿保留在原作用域内且不可见、不可写，切换员工后无法访问旧作用域。
- **同源与防越权**：写操作要求同源会话、JSON 请求体与宿主连接保护，拒绝任何试图越权的员工 ID、账号 ID、任意 URL、摘要或规则集参数；Client 提交的期望版本与摘要仅用于 CAS 比对，权威值一律由 Host 从库中重算。

### 2.2 凭据、数据所有权与保留策略

| 数据类别 | 唯一所有者与存储位置 | 保护、保留与清理策略 |
| --- | --- | --- |
| Coremail 会话、Cookie、网页凭据、令牌 | M0 宿主私有能力（插件不读取、不保存） | 插件只通过宿主受控接口发起调用，不在 SQLite、Client 或日志中留存任何会话明文；插件仅保存 Host 在 IAM 作用域下签发的 `account_id`。M0 负责会话隔离、换号、注销、过期与撤销清理 |
| 已同步邮件摘要与正文缓存 | 插件 SQLite（`mail_message`、`mail_folder`），按 `account_id` 隔离 | 账号解绑或移除时立即停止任务并清理缓存；正文视作不可信输入并按模块 2 沙箱渲染。缓存可由服务端重建，清理缓存不得误删本地未发送草稿 |
| 全量企业通讯录缓存与显式绑定 | 插件 SQLite（`mail_oab_contact`、`mail_contact_binding`），按 `account_id` 隔离 | 完整落盘 Coremail OAB 返回的所有字段（`email`/`name`/`mobile`/`duty`/`dept`/`oab_id` 及 `raw_oab_json`），随本地用户数据目录权限保护；企业私有模型 `ctx.llm` 可按业务需要读取；解绑即随级联删除清空，审计表仍严格零 PII（仅记条数） |
| 草稿/修订、受保护策略、DLP 评估、发送确认、发送作业/尝试、对账证据与审计 | 插件 SQLite（表结构见模块 8 §6） | 按账号作用域隔离，不存凭据明文；草稿支持软取消并保留修订；审计仅追加且零正文。卸载时提示用户显式选择保留或清理 |
| 运行诊断 | 受控诊断事件与稳定错误码 | 不记录正文、地址、主题、附件名、Cookie、令牌或服务器原始响应；只记录稳定错误码、作业/请求标识与计数 |

- **持久化安全边界**：V1.0 以操作系统账户隔离和仅当前用户可读写的目录/文件权限作为边界，不自研字段加密，也不宣称 SQLCipher 或 WORM 不可篡改存储。终端全盘加密属于运维部署建议，不作为软件落盘前置条件。
- **作用域与切号**：所有 SQL 查询一律携带 `WHERE account_id = ?`，拒绝跨账号引用与越权游标。切换账号时，Host 先取消旧查询、关闭旧库句柄并通知 Client 清空内存，再打开新账号上下文。
- **离线与完整性**：V1.0 不承诺离线读信，仅在当前 IAM 校验有效时读取当前会话已同步数据。当数据库 `schema_version` 高于当前代码版本时，插件拒绝启动；写事务失败整体回滚，受保护策略损坏时返回不可用并阻断发信。

## 3. 宿主认证前置与同步

### 3.1 M0 宿主认证桥（外部依赖，未实现）

上游 Zy-Mail 与 `032C` 的壳内认证机制不属于本仓公开 API。本插件不自建浏览器窗口、不读取外部 Cookie 库或 `safeStorage`、不启动 CDP、不写私有 session 文件。实网收发必须依赖宿主安全团队提供的版本化 `HostCoremailSessionPort`，至少冻结以下语义：

- 基于当前 DSH IAM 绑定账号执行受控调用或返回**仅宿主可用的不透明会话句柄**，插件不接触 Cookie、密码、令牌或浏览器参数。
- 提供账号绑定核对、只读文件夹/列表查询、正文读取、受控发送、会话状态与失效通知、取消、超时/未知分类，以及注销/换号/卸载清理。
- 每次调用具备并发限制、截止时间与取消语义；调用取消或超时不代表远端未执行，投递超时或取消一律归类为 `unknown`。
- 明确声明是否支持服务端 `folderRole`（`spam`/非垃圾/`unknown`）、发送关联查询（服务端保存 ID 或唯一 `attempt_correlation_id` 匹配）以及可选的全量 OAB 只读同步；缺少对应能力时，插件显式降级为 `unknown`、禁用对账或退化为纯本地历史 + 绑定排序，绝不猜测。
- M0 未通过或未发布批准版本时，Host 返回 `transport.available = false`，同步、发信与对账保持禁用，仅允许 M1 `FakeTransport` 离线测试。

### 3.2 只读同步与能力探测

- **窄端口封装**：Host 通过 `TransportPort` 封装账号、文件夹、列表、正文、可选 OAB 全量只读同步、投递与对账，Client 不直连 Coremail。V1.0 仅启用模块 8 所需只读与单次投递子集，不调用标记写、撤回或附件上传端口。
- **轮询与退避**：`mail.sync.intervalSec` 默认 `60` 秒（允许 `15–3600` 整数，由 Host 校验持久化），仅控制后台只读轮询间隔，不承诺准点推送。手动与后台同步共用单账号单在途锁；遇到 429 或超时执行有界指数退避与抖动，遇到认证失败立即停止轮询并等待重新认证。
- **能力探测与降级**：目标企业缺失增量游标或 `UIDVALIDITY` 时，Host 保守回退全量重扫并在界面标注“非实时/可能延迟”；游标失效时重建对应文件夹缓存。服务端文件夹角色变更或消息移动后，Host 在同一事务内重算 `spam_state` 并失效派生摘要。
- **协议与 CLI 边界**：V1.0 只走 M0 受控 Coremail 传输，不将网页会话用于 IMAP/SMTP，不收集用户邮箱密码，也不调用旧 Zy-Mail CLI 或其子进程。

### 3.2.1 垃圾判定权威（`SpamAuthority`）

- `SpamAuthority` 是 `spam_state` 的唯一写入者，只采信 M0/Transport 提供的已确认 `folderRole` 或受信任服务端显式分类，不运行本地启发式或 Bayes 垃圾分类，也不凭主题/发件人猜测。
- 分类规则：服务端文件夹角色为 `spam` → 写入 `spam`（`spam_source = 'folder_role'`）；M0 确认具备分类能力且角色为 `inbox`/`sent`/`archive`/`other` → 写入 `clean`；角色缺失或分类能力未确认 → 写入 `unknown`。`isSpam === false` 仅是 `clean` 的只读派生别名，`unknown` 与 `spam` 均不满足非垃圾条件（亦不进入收件人历史提取），且 `clean` 不代表内容安全。
- 文件夹角色变更或消息移动时，Host 在单个事务内同步更新 `spam_state` 并清理派生摘要，审计仅记录状态与来源枚举，不记录主题或地址。

### 3.3 Coremail HTTP 传输剖面与 Host 端口

**证据边界**：基于 Zy-Mail `v2.0.11` 源码（`src/infrastructure/coremail/coremail-gateway.js` 与 `src/adapters/sidecar/services/image-proxy.js`）盘点，上游共封装 22 个 Coremail HTTP 接口（19 个在调用链中，3 个无调用者）。这些条目仅反映上游传输事实，不代表本仓现成 API 或目标企业兼容性承诺；原生适配器不导入上游代码，须在目标企业逐项验证存在性、返回结构与限额。下文 `json:<func>` 简写 `POST /coremail/s/json?sid=…&func=<func>`。

#### 3.3.1 传输架构保留的 20 个 Host 内部接口

下表 20 个接口按职责拆分为 Host 内部窄端口，Client 与任何未来工具不接触 URL、`sid`、`key`、Cookie 或底层异常。**V1.0 实际启用 `MailboxReadPort`、`MailboxHierarchyPort`、`MessageReadPort`、`ThreadReadPort`（可选降级）、`DirectorySyncPort`（M2 可选启用，用于 5 级组织亲近度排序，无能力自动降级）与 `DeliveryPort`（M2 起）**；其余端口为后 V1 域保留，不注册 V1 路由，也不纳入 V1 验收。

| Host 端口与唯一职责 | 上游参考接口 | 启用时的行为与安全边界 |
| --- | --- | --- |
| `MailboxReadPort` / `SessionHealthPort`：列表分页、同步拉取与只读探活 | `json:mbox:listMessages` | 分页与增量同步解耦，翻页不推进同步水位；探活只读不改已读状态，401/会话失效立即停止并交还宿主重认证，不自动循环登录 |
| `MailboxHierarchyPort`：文件夹树与未读统计 | `json:mbox:getAllFolders`、`json:mbox:getFolderStats` | 以账号作用域内稳定 ID 管理文件夹；未读统计仅作展示派生值，接口失败或不支持时显示未知或隐藏，不伪造 `0` |
| `MessageReadPort`：正文、附件元数据与白名单头 | `POST /XT5/jsp/readMessage.jsp`、`GET /mbox-data?…&mode=text` | 正文与 HTML 按不可信输入走模块 2 净化与沙箱；仅提取白名单头，`References`/`In-Reply-To` 仅用于线程关联而不作认证依据；限时限量限字节，原始响应不写日志 |
| `ThreadReadPort`：服务端线程与成员（可选降级） | `json:mbox:listThreads`、`json:mbox:getThreadMessageInfos` | 服务端支持时优先采用，缺失成员标注未知；不支持或失败时按已取回的 `References`/`In-Reply-To` 本地回退，不凭主题或发件人猜测合并 |
| `MailFlagPort`：远端标记批量修改（后 V1 保留） | `json:mbox:updateMessageInfos` | V1 不启用；未来启用时须记录操作 ID 与前置版本，超时或部分成功记 `unknown` 并回读核实，5 秒撤销须通过回读校验后再发新补偿写 |
| `RecallExecutorPort`：已发邮件撤回（后 V1 保留） | `json:mbox:recallMessage2` | V1 不启用；未来启用时仅消费人工批准且至多尝试一次，明确区分失败、部分成功与超时未知，未知绝不自动重试 |
| `ComposeInitPort`：新写/回复/转发种子（后 V1 保留） | `json:mbox:compose`、`POST /XT5/jsp/mail.jsp?func=getInitCompose` | V1 不启用（V1 回复/转发由 Host 从已读邮件构造纯文本引用）；未来启用时仅用于初始化草稿，禁止透传 `action: deliver` |
| `AttachmentUploadPort`：草稿附件上传（后 V1 保留） | `POST /XT5/jsp/upload.jsp?func=directData` | V1 不启用；未来启用时仅由 Host 读取授权字节并按不透明引用管理，未完成上传前禁止送审与投递 |
| `AttachmentDownloadPort`：普通与 TRS 大附件下载（后 V1 保留） | `GET /mbox-data?…&mid=…&part=…`、`GET /coremail/viewDownloadFile.jsp` → `GET /coremail/downloadFile.jsp` | V1 不启用；未来启用时严格按不透明引用授权，TRS 两跳下载限制为已配置同源主机与临时内存 Cookie 作用域，遇登录页或异源跳转即判失败 |
| `InlineImagePort`：正文内嵌图片（后 V1 保留） | `GET /coremail/s?func=mbox:getMessageData&mid=…&part=…` | V1 不启用；未来启用时仅凭 Host 签发的内容引用映射 `mid`/`part`，校验 MIME 与字节上限，绝不向 Client 暴露 `sid` 或直连 URL |
| `DirectorySyncPort`：全量 OAB 通讯录只读同步（V1.0 可选启用） | `oab:getDirectories`、`oab:listEx`、`POST /XT5/jsp/contact.jsp?func=oab:search` | 按 `PAGE_SIZE=500`、`PAGE_ATTEMPTS=3`（指数退避、页间 `200ms`）分页拉取并完整落盘 OAB 返回的所有字段，全量成功后原子替换旧快照（部分失败保留原快照）；单账号低频刷新（默认 6h）；M0 不支持或失败时自动降级为纯本地历史 + 绑定排序 |
| `DeliveryPort`：单次真实投递（M2 起启用） | `POST /common/mbox/compose.jsp?func=mbox:compose`（`action: "deliver"`） | 仅由 Host 发送调度器在 `SendGate` 与唯一 `attempt` 落盘后调用一次；服务器明确接受记 `sent`，明确拒绝且未提交记 `failed_known`，断线/超时/响应损坏记 `sent_unknown` 且绝不重投 |

#### 3.3.2 明确不启用的 2 个接口

- **个人通讯录检索**：`pab:searchContacts` 不迁入本插件（V1 显式绑定由本地 `mail_contact_binding` 承载）。
- **服务端搜索**：无调用者的 `mbox:searchMessages` 不迁入；未来若引入搜索，须独立评审索引范围、垃圾排除、DLP 与权限边界。

#### 3.3.3 横切失败语义

- **双层认证缺一不可**：`ctx.iam` 校验当前员工身份，M0 宿主端口提供 Coremail 会话；任一层失效立即拒绝本次调用并引导重认证，不降级匿名，也不拿旧缓存替代读取权限。
- **以业务语义判成功**：HTTP 200/302、HTML 登录页、非成功 `code` 或缺少必需字段均不能判定成功。适配器统一归类为成功、权限失效、限流、明确失败、结果未知与不可用；原始 HTML、异常栈与含 `sid` 的 URL 绝不进入 UI 或日志。只读请求可执行有界退避重试；投递、标记写、撤回与上传在结果未明前严禁盲重试。

## 4. 外发内容检查（复用共享引擎）

### 4.1 规则源与求值边界

- V1.0 DLP 针对即将外发的**纯文本主题与正文**执行本地内容检查，不覆盖附件/OCR/外链目标，也不向用户提供关闭开关。
- 插件直接复用 `@heluo/forge-core-policy` 既有导出：调用 `compileContentRules([], 'org')` 编译规则，调用 `scanPayloads(rules, [{ field: 'subject', text: subject }, { field: 'text', text: text }], { maxBytes: 262144 })` 执行扫描，并按模块 8 §7.1 计算 `ruleSetVersion`。V1.0 不接受用户、Client 或模型传入自定义规则。
- 严重度裁决完全遵循共享包：`hard` 直接阻断；`confirm` 触发 Host UI 单次确认；`soft` 仅记录类别计数。遇到 `skipped`（含 `binary`/`truncated`）、超 `262144` 字节上限、编译/执行异常或规则集不可用时，Host 一律返回 `SAFETY_UNAVAILABLE` 并阻断发送，绝不截断放行。UI 仅展示 `redactExcerpt` 脱敏摘要，绝不将命中的原文写入日志或审计。

### 4.2 `SendGate` 集成与禁止事项

- Host 在 `SendGate` 中从数据库完整重建当前账号草稿快照后执行扫描，不信任 Client 传入的局部文本或已通过标记。命中 `confirm` 或受保护收件人时，Host 生成唯一 `mail_send_confirmation`（TTL 5 分钟、强绑定全部版本与摘要、单次消费）；V1.0 不注册 `mail.*` 工具，因此不叠加第二套策略确认卡。
- **严格禁止**：复制 `content-rules.mjs` 正则或严重度表；将 `soft` 当作安全通过；在错误消息或堆栈中带出正文；因共享策略包默认关闭全局 `contentGate` 而跳过本地 `SendGate` DLP。

## 5. 发信事务、取消窗口与只读对账

### 5.1 权威状态机与单次投递

- 状态名与合法迁移严格以[模块 8 §8.3](08-v1-implementation-contract.md#83-sendjobstate规范名ui-中文映射单列) 为准：`pending_undo → ready → sending → sent | failed_known | sent_unknown`，以及 `pending_undo → cancelled` 和启动恢复时的 `pending_undo/ready → expired_unsent`。
- `mail.send.undoDelayMs` 默认 `4500`（允许 `0–10000` 整数，修改仅影响新作业）。延迟为 `0` 时作业直接进入 `ready`；否则进入 `pending_undo` 并由 Host 记录 UTC `cancelBefore`。取消请求与到期调度通过 `BEGIN IMMEDIATE` 与条件更新串行竞争，至多一方成功；到达 `cancelBefore` 后即不可取消。
- 唯一调度器在事务内将 `ready` 原子更新为 `sending` 并插入 `PK = job_id` 的唯一 `mail_send_attempt`（`attempt_no = 1`、`claim_token`），提交后再持令牌调用 `DeliveryPort` 一次。投递完成后，Host 在同一事务提交 `mail_send_attempt.outcome`、`mail_send_job.state`、必要证据与审计。
- 插件重启时，启动恢复先串行扫描当前账号库：将遗留 `sending` 一次性投影为 `sent_unknown`（永不重投），将尚未产生 `attempt` 的 `pending_undo`/`ready` 转为 `expired_unsent` 并提示用户显式重发（绝不自动补发）。

### 5.2 幂等与有界只读对账

- 同一发送确认只消费一次，同一作业只产生一次 `attempt`；重复点击、重放请求、重复调度或进程重启均不会引发第二次网络投递。
- 仅当 M0/Transport 明确声明具备已发送箱关联查询能力时，`SentReconciler` 才对 `sent_unknown` 作业发起有界只读对账（单次超时 30 秒、每 5 分钟至多一次、每账号单在途）。只有服务端返回的保存 ID 或唯一关联标识与本地 `attempt` 强匹配时，Host 才写入 `mail_sent_evidence` 并将状态转为 `sent`；未查到、超时或权限失败一律保持 `sent_unknown`，绝不判定“未送达”或自动重投。

## 6. 零正文审计与受控诊断

- 每次关键写操作与发送状态变更均在同一事务中追加 `mail_audit_event`；若安全关键写入的审计落盘失败，Host 直接拒绝本次写或投递。
- 审计字段采用严格闭集：时间、账号伪标识、触发方、动作名、结果与稳定错误码、草稿/作业 ID、摘要前缀、计数、规则集版本与受保护策略版本。**严禁记录**邮件正文、主题、邮箱地址、文件夹名、附件名、命中的原文或任何凭据；需区分文件夹类别时仅记录角色枚举（`inbox`/`archive`/`spam`/`other`/`unknown`）。
- 诊断信息只输出稳定错误码与通用中文提示，不暴露底层 HTTP 响应、服务器原始错误文本、堆栈、`sid` 或 URL。

## 7. 里程碑、验证与回退策略

- 全方案唯一路线遵循[模块 8 §3](08-v1-implementation-contract.md#3-唯一里程碑与门禁)：`M0 宿主认证 go/no-go → M1 离线安全核心 → M2 真实传输与受控验收`。M0 未通过时，同步、发信与对账保持关闭，仅运行 M1 `FakeTransport` 离线验证；M0/M1/M2 任一未通过均不打包、不默认启用。
- 若 M2 实网适配器出现异常，运维或宿主立即停用实网传输并回退至 `transport.available = false` 只读/禁发态，完整保留本地未发送草稿、已发送证据与未知对账记录；绝不退回旧 CLI，绝不伪造成功，也绝不自动补发历史作业。

## 8. 与其他模块的边界

- **模块 1/2**：负责宿主槽位、容器隔离、高密度列表与 HTML 沙箱显示，不持有安全裁决权威。
- **模块 3**：提供纯文本写信、受保护名单配置与发送确认交互，直接消费本模块提供的 DLP 适配与安全状态，不复制规则或直连传输。
- **模块 8**：V1.0 唯一实施合同（API、DDL、摘要、状态机、配置、文件边界与验收），冲突处一律以模块 8 为准。
- **模块 4/5/7/9**：非 V1 规划存档，不在本模块暴露调用面；M0 宿主认证桥由宿主安全团队在宿主侧独立评审与实现。
