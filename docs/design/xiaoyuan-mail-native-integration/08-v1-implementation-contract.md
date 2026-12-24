# 模块 8：V1.0 基础邮件闭环实施合同

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040H |
| 文档名称 | 模块 8：V1.0 基础邮件闭环实施合同 |
| 版本 | V1.0.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 邮件插件实施组；宿主认证桥由小原 Work 宿主安全组负责 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前无 `@heluo/forge-plugin-mail` 实现包、无宿主 Coremail 认证桥、无邮件测试执行结果。本文件是待建包合同，不是实现或验收通过证据，也不把真实机器联调写成已完成。 |
| 模块状态 | 规划（待建包实现；非插件实现） |

> 本文件是 **V1.0 范围内唯一实施合同**。父设计及模块 1–3、6 中与本文冲突的 V1 范围、接口、状态、存储或验收项，以本文为准；模块 4、5、7、9 不属于 V1.0，仅保留为后续立项输入，禁止据此注册工具、迁移 CLI 或宣称 V1 范围。

## 1. V1.0 承诺与明确排除

### 1.1 V1.0 只交付一条闭合主线

V1.0 是面向个人工作邮箱的只读/写信最小闭环：

1. 经当前员工 IAM 与 Host 绑定的**一个**企业邮箱账号打开原生邮件面板。
2. 收件箱/文件夹列表、显式同步、高密度两栏阅读；正文按不可信 HTML 净化并在无 `allow-same-origin` 的沙箱渲染，远程图片默认阻断。
3. 纯文本写信、回复、转发（不转附件；回复/转发正文从已读取邮件构造纯文本引用），按 Host 草稿模型自动保存；提供基于 14 级确定性多信号排序的收件人智能选择器（整合正常邮件历史衰减、同组共现、零输入推荐、全量字段企业通讯录（含组织亲近度）与显式姓名绑定，同时保留手工键入完整地址）。
4. 本地可编辑的**受保护收件人**名单（默认就绪的空名单）与 Host `SendGate`：IAM、草稿修订与摘要、受保护收件人、共享规则引擎 DLP、附件禁用、唯一发送授权。
5. 可配置延迟窗口内的本地取消、到期单次投递、已知失败与 `SENT_UNKNOWN` 保守结果；未知结果只做有界只读核对，绝不自动重投。
6. 零正文审计、只读内建诊断与关闭/卸载后的最小数据保留。

### 1.2 V1.0 明确不包含（不进入建包清单、路由、工具、Skill 或验收）

- AI 帮写、模型调用、`ctx.llm`、`ContextEgressGate`、主对话草稿交接、剪贴板自动交付、专家路由。
- 发后邮件撤回及撤回审批台、审批队列/历史，及任何 `ApprovalRequest` 实体。
- 附件上传/下载、大附件 TRS、内嵌图片解码、附件中心、附件 OCR/DLP。
- 今日工作台、待办、知识卡片、优先级规则与历史重算、本地全文搜索/FTS。
- 邮件模板工具或模板库、发件人域名启示之外的生态联动、DOP/Gitee 接入。
- 全部 `ctx.tools.register`（含 Agent `contacts_lookup` 工具）、Agent Skill、旧 CLI/Skill 预检及迁留门禁（收件人排序与绑定仅向 Host WebUI 提供，不注册 Agent 工具）。
- 富文本 HTML 写信、草稿硬删除、批量标记/归档、5 秒邮件标记补偿写。

以上能力需各自有真实用户问题、负责人、数据模型和单独评审，不能从本文件或旧模块 4/5/7/9 自动继承“V1”身份。

## 2. 权威模型（一行一个产生者）

| 事实 / 谓词 | 唯一产生者 | 存储与作用域 | 失效 / 重判 |
| --- | --- | --- | --- |
| 当前员工与会话 | Host IAM；每次 Host HTTP 入口校验 | 不写插件凭证表；以 Host 注入身份为准 | IAM 失效立即拒绝并清空 Client 上下文 |
| 邮箱账号绑定与传输会话 | M0 宿主 `HostCoremailSessionPort`；插件 `account_id` 由 Host 在 IAM 作用域内签发 | `account_binding` 只存 `account_id`、作用域与显示邮箱 | 解绑/换号关闭旧 DB 句柄与任务；不把会话 Cookie 写入插件库 |
| 邮件与服务端文件夹角色 | `TransportPort.syncFolder` / `TransportPort.syncMessages` 归一化服务端数据 | `mail_folder`、`mail_message`；每行带 `account_id` | 显式同步替换/合并对应文件夹；消息移动后角色变化立即重算 `spam_state` 并清除其派生摘录 |
| `spam_state`（`clean` / `spam` / `unknown`） | 只由 `SpamAuthority` 在同一持久化事务内写入；输入是 `mail_folder.role` 或受信任传输显式分类 | `mail_message.spam_state`、`spam_source`、`spam_rule_version` | 服务端文件夹角色=`spam` → `spam`；角色=`inbox`/`sent`/`archive`/`other` 且来自已确认的分类能力 → `clean`；角色缺失/分类能力未确认 → `unknown`。**`unknown` 不是 `false`，不进入任何派生的非垃圾结果（含收件人历史提取）。** 用户“标为垃圾/移出”迁出 V1；V1 仅反映服务端权威，若 M0 分类能力不存在则显示未判级并只提供普通阅读。 |
| 本地通讯录与组织路径缓存 | `OabSyncAuthority` 经 M0 `DirectorySyncPort` 全量拉取并落盘 | `mail_oab_contact`（按 `account_id` 隔离；完整保存所有 OAB 字段与 `raw_oab_json`） | 每账号单在途、低频周期刷新（默认 6h）；M0 未声明能力或同步失败时自动降级为纯本地历史 + 显式绑定排序，不阻断写信；解绑即清空 |
| 显式联系人绑定与收件人排序 | `ContactBindingAuthority` + `ContactsRankingEngine` | `mail_contact_binding`（按 `account_id` 隔离）+ 60s 内存缓存 | 仅扫描 `spam_state = 'clean'` 邮件与本账号本地发件历史；按 `(account_id, dataEpoch)` 隔离并在写事务提交后递增 `dataEpoch` 自动失效；全量候选先判定歧义再截断 `limit=20` |
| 裸邮箱显示名反查（只读） | `ParticipantNames`（读路径实时补全，不回写库） | 无独立表；按 `mail_oab_contact → mail_contact_binding → mail_message(clean,inbound)` 顺序取首个命中 | 仅补全缺失显示名的裸地址（单批上限 `200`）；已有服务端显示名永远优先；不改动出站头 |
| 个人纯文本邮件签名 | `MailSignatureAuthority` | `mail_signature`（按 `account_id` 隔离，每账号至多一条） | 新建/回复/转发草稿按需自动附加一次（已存在同文本尾块时去重，不猜姓名/手机号）；签名进入权威草稿 `text`，一并纳入 `draftDigest` 与 DLP 扫描 |
| 草稿正文与修订 | `DraftAuthority`；唯一写入口 `createDraft/reviseDraft/softCancelDraft` | `mail_draft` + `mail_draft_revision`，CAS `draft.revision` | 任何发件人/收件人/主题/正文/线程字段改变递增修订并重算 `draftDigest`；软取消可保留旧修订，不物理删 |
| 受保护收件人策略 | `ProtectedRecipientAuthority` | `mail_protected_policy`，与插件同一 SQLite，唯一权威，无独立策略文件 | 账号首次绑定在同一事务原子创建 `ready, version=1, recipients=[]`；修改携带 `expected_version`；无 `expires_at`、无自动失效、无历史整库回滚。损坏/缺失读失败 → `invalid`/`unavailable` 并阻断；仅用受 IAM 与显式确认保护的 `reset` 重建空名单并写审计、递增版本 |
| 内容风险与摘要 | `MailDlp` 调 `@heluo/forge-core-policy` 的 `compileContentRules`/`scanPayloads`；`draftDigest` 只由 `digest.mjs` 计算 | 结果可短时保存在 `mail_dlp_eval`，以摘要、规则版本、作用域绑定 | 不写第二套规则表/严重度算法；`hard` → 阻断；`confirm` → 单一发送确认；`skipped`/`truncated`/规则加载失败 → 安全不可用阻断；`soft` 仅审计分类计数 |
| 发送确认 | `SendGate`：`mail_send_confirmation` | 绑定员工、账号、草稿修订、摘要、受保护策略版本、规则集版本、请求动作、过期和单次消费 | 任一字段变化/摘要漂移/过期/跨账号/重复消费拒绝；仅通过 Host UI 确认 |
| 发送作业与投递尝试 | `SendCoordinator` / 唯一调度器；一次作业至多一次网络投递尝试 | `mail_send_job` + `mail_send_attempt` | `pending_undo → ready → sending`；`sending` 前持久化 attempt 行；启动时发现遗留 `sending` 只能投影为 `sent_unknown`，尚未领取的 `pending_undo/ready` 转 `expired_unsent` 并提示重新发起；没有自动再次投递路径 |
| 已发送强证据 | `SentReconciler` 将传输返回的已保存 Sent ID 或服务端 `attempt_correlation_id` 匹配到持久作业 | `mail_sent_evidence` | 仅在传输明确声明支持关联查询且证据唯一匹配时 `sent_unknown → sent`；查不到/超时/不确定保持 `sent_unknown`，绝不派生“未投递” |
| 审计 | 各域写入口经同一 `AuditSink`，同事务追加 | `mail_audit_event` 仅闭集字段 | 不含主题、地址、文件夹名、附件名或正文；写前审计失败则写/发送拒绝 |

**术语**: `isSpam === false` 仅是 `spam_state === "clean"` 的只读派生别名；不是“已认证安全发件人”。`isSpam === true` 表示服务端垃圾文件夹/显式分类；`unknown` 不满足 `isSpam === false`。V1 的唯一谓词使用者是阅读/同步过滤与徽标；不得据此宣称内容安全。

## 3. 唯一里程碑与门禁

| 里程碑 | 范围与交付 | 前置 | 可执行准出 |
| --- | --- | --- | --- |
| **M0 宿主认证 go/no-go（外部依赖）** | 宿主安全组发布版本化的 `HostCoremailSessionPort`：账号绑定/校验、受控调用、会话过期/撤销通知、取消/超时/未知分类、并发限制、卸载清理；同时确认服务端文件夹角色/垃圾分类、发送关联查询与可选 OAB 全量只读同步能力 | 宿主侧安全评审、锁定 `.dsh-version` 目标源码 | 只读受控企业账号上通过会话隔离、换号/注销、过期、取消、未知取消的重放；发布接口版本与证据。**未通过则 V1 只能停留在 M1 虚拟传输，不打包、不默认启用、不宣称安全收发。** |
| **M1 离线安全核心（本仓可独立构建/测试）** | 新包、SQLite 迁移、digest、DLP 适配、SendCoordinator、Fake Transport、HTTP/Client 列表阅读写信与发送交互、单元与集成测试 | M0 语义草案可作为端口形状；不依赖真实认证 | `node --test packages/forge-plugin-mail/test/unit/*.test.mjs`、`.../test/integration/*.test.mjs`、`node scripts/check-docs.mjs .` 通过；无真实网络调用 |
| **M2 真实传输与受控验收** | 实现 `HostCoremailTransport` 适配器；使用 M0 批准 API 跑指定测试账号的真实同步/读取/发送；纳入打包门控 | M0 批准且 M1 通过 | 受控账号同步/读取/草稿发送/取消/已知失败/未知对账测试记录；未知不重投；打包与默认启用审查通过。未过 M2 不发布默认启用 |

没有第二套 A/B/C 阶段。模块 4/5/7/9 的“Phase”字样全部失效，直到各域另行立里程碑。

## 4. 文件边界与按文件步骤

### 4.1 新建 allowlist（新增包内文件；实施不得越界改其他业务包）

| 路径 | 动作 | 里程碑 | 内容 / 完成判据 |
| --- | --- | --- | --- |
| `packages/forge-plugin-mail/package.json` | Create | M1 | 私有包 `@heluo/forge-plugin-mail`，真实 `test`、`engines.dsh`、client/bundle 声明 |
| `packages/forge-plugin-mail/cordis.patch.yml` | Create | M1 | 仅装配邮件插件；无工具/Skill 子插件、无 AI/审批子系统 |
| `packages/forge-plugin-mail/client.js` | Create | M1 | WebUI 入口、槽位注册与 bundle 入口；DOM/状态不持有权威权限 |
| `packages/forge-plugin-mail/locale/{zh,en}.json` | Create | M1 | 中文为主，稳定错误码映射；不含未实现功能文案入口 |
| `packages/forge-plugin-mail/icon.svg` | Create | M1 | 16×16 线性图标，`currentColor` |
| `packages/forge-plugin-mail/src/index.mjs` | Create | M1 | Host `apply(ctx)`：注入 IAM/webServer/credentials，注册路由、作业调度、迁移；无 tools/skills/llm |
| `packages/forge-plugin-mail/src/routes.mjs` | Create | M1 | §5 HTTP API 的唯一注册与请求校验；每次校验 IAM 与账号作用域 |
| `packages/forge-plugin-mail/src/domain/digest.mjs` | Create | M1 | `draftDigest` canonical JSON + SHA-256；唯一导出 |
| `packages/forge-plugin-mail/src/domain/drafts.mjs` | Create | M1 | 草稿/修订/CAS、纯文本+线程字段校验、软取消 |
| `packages/forge-plugin-mail/src/domain/contacts-ranking.mjs` | Create | M1 | 14 级确定性多信号收件人排序（30 天半衰期、角色权重、群发衰减、同组共现、5 级组织亲近度、`pinyin-pro` 拼音匹配、`(account_id, dataEpoch)` 缓存与全量判歧义） |
| `packages/forge-plugin-mail/src/domain/contact-bindings.mjs` | Create | M1 | 当前账号显式姓名-邮箱绑定管理（NFKC 规范化、去重、零正文审计） |
| `packages/forge-plugin-mail/src/domain/oab-sync.mjs` | Create | M1 | OAB 全量字段低频只读同步与降级（分页拉取并完整落盘全部返回字段；无 OAB 能力自动降级纯本地排序） |
| `packages/forge-plugin-mail/src/domain/participant-names.mjs` | Create | M1 | 读路径裸邮箱显示名反查（`OAB → 绑定 → clean 来信历史`，单批 `≤200`，不回写库） |
| `packages/forge-plugin-mail/src/domain/mail-signature.mjs` | Create | M1 | 纯文本个人签名管理与单次幂等附加（防重复、排除引用区、纳入 `draftDigest` 与 DLP） |
| `packages/forge-plugin-mail/src/domain/protected-recipients.mjs` | Create | M1 | 默认空且 ready、`expected_version`、reset、命中 To/Cc/Bcc |
| `packages/forge-plugin-mail/src/domain/spam-authority.mjs` | Create | M1 | 唯一写 `spam_state`，输入角色，未知隔离 |
| `packages/forge-plugin-mail/src/domain/dlp.mjs` | Create | M1 | 调用共享 `forge-core-policy` 规则；fail-closed 适配；无自有正则表 |
| `packages/forge-plugin-mail/src/domain/html-sanitizer.mjs` | Create | M1 | Host 不可信 HTML 白名单净化；禁用脚本/表单/外部资源/可点击链接；失败回退纯文本；不手写正则解析器 |
| `packages/forge-plugin-mail/src/domain/send-gate.mjs` | Create | M1 | IAM、草稿、protected、DLP、confirmation；创建 job 的唯一入口 |
| `packages/forge-plugin-mail/src/domain/send-coordinator.mjs` | Create | M1 | 取消、到期、attempt 领取、一次投递、状态迁移、启动恢复 |
| `packages/forge-plugin-mail/src/domain/sent-reconciler.mjs` | Create | M1 | 有界只读对账，仅强证据更新 sent |
| `packages/forge-plugin-mail/src/domain/audit.mjs` | Create | M1 | 闭集零正文追加写 |
| `packages/forge-plugin-mail/src/domain/settings.mjs` | Create | M1 | 配置 schema/default/读取者 |
| `packages/forge-plugin-mail/src/store/sqlite.mjs`、`src/store/migrations.mjs` | Create | M1 | WAL、foreign_keys=ON、busy_timeout、schema 版本与事务；实现 §6 |
| `packages/forge-plugin-mail/src/transport/port.mjs`、`error-map.mjs`、`fake.mjs` | Create | M1 | 端口接口、稳定错误分类、确定性测试替身 |
| `packages/forge-plugin-mail/src/transport/host-coremail.mjs` | Create | M2 | 经 M0 批准接口的实网适配器；M1 不创建 |
| `packages/forge-plugin-mail/src/ui/App.jsx`、`MailList.jsx`、`Reader.jsx`、`Compose.jsx`、`RecipientPicker.jsx`、`SendJobStatus.jsx`、`Settings.jsx`、`styles.css` | Create | M1 | 原生壳、列表/阅读、纯文本写信、智能收件人选择器、确认/发送结果、受保护名单；`.fmail-root` 等规则见模块 1/2 |
| `packages/forge-plugin-mail/test/unit/{digest,dlp,html-sanitizer,drafts,contacts-ranking,contact-bindings,participant-names,mail-signature,spam,protected,send-gate,send-state,audit}.test.mjs` | Create | M1 | 关键规则、14 级排序、净化 XSS/资源阻断与迁移单测；使用显式时钟/故障注入 |
| `packages/forge-plugin-mail/test/integration/{mail-flow,reconcile,restart-crash,http-iam}.test.mjs` | Create | M1 | FakeTransport 端到端：0/5s 窗口、取消竞态、未知不重投、崩溃恢复、跨账号拒绝 |
| `packages/forge-plugin-mail/test/contract/{transport,host-auth}.test.mjs` | Create | M1/M2 | M0 契约夹具与兼容门禁；M2 才以真实适配器执行 |
| `packages/forge-plugin-mail/README.md`、`docs/DETAIL.zh.md` | Create | M1 | 包使用/状态说明；不夸大已实现 |
| `docs/design/README.md` | Modify | M1 | 登记模块 8 与 V1.0 收敛范围；保留历史索引链接 |
| `deploy/build.json`（仅发布打包时） | Modify | M2 | 仅 M0+M1+M2 通过后把 `forge-plugin-mail` 加入随包扩展；权限受影响范围另按仓库配置约定审阅 |

**明确不修改**: `packages/forge-core-policy/**`（V1 只导入已导出函数，不新增策略动作/不改 `classify.mjs`/不登记 `mail.*`）；`services/forge-desktop/enterprise-config.mjs`（无新企业配置键）；任何旧 CLI；任何其他插件业务代码。因 V1 无 Agent 工具，`ctx.tools.guard` 与 `mail.*` 策略登记不在本里程碑内。

### 4.2 实施顺序（每步完成后可构建/可测）

1. 建包骨架、依赖声明、locale/icon；测试 `package-shape`、静态隔离（仅允许 UI `.fmail-*` CSS 与宿主公开注入）。
2. 落 §6 迁移与存储层；运行 migration 幂等、作用域隔离、事务回滚测试。
3. 落 §7 digest 与 DLP 适配；对照固定测试向量（UI 只接收 Host 结果）与 hard/confirm/skipped/truncated 用例。
4. 落账号/文件夹/消息同步模型与 `SpamAuthority`；FakeTransport 覆盖 clean/spam/unknown 与角色变更失效。
5. 落草稿/受保护名单/发送确认/发送作业/取消/未知对账/审计；故障注入覆盖 §8 全部窗口。
6. 落 Host 路由；IAM/作用域/CAS/错误码契约测试。
7. 落 Client 槽位、列表/阅读沙箱、纯文本写信与确认/状态 UI；禁止出现延期功能入口。
8. M1 全量测试通过 → 进入 M0 接口联审；M0 go → 才实现 `host-coremail.mjs` 和 M2 受控验收。

## 5. 最小 Host API（`ctx.webServer` 下相对前缀 `/mail/v1`；最终注册形状按 Host 公开契约）

所有请求由 Host 注入当前 IAM 主体；Body 不接受员工 ID 或内部账号越权字段。写请求须同源、JSON，并走 Host CSRF/连接保护。错误统一 `{error:{code,message?,retryable:boolean,details?}}`，稳定 code 至少：`IAM_DENIED`、`MAIL_NOT_BOUND`、`TRANSPORT_UNAVAILABLE`、`SESSION_EXPIRED`、`INVALID_INPUT`、`NOT_FOUND`、`STALE_REVISION`、`SAFETY_UNAVAILABLE`、`DLP_BLOCKED`、`DLP_CONFIRM_REQUIRED`、`PROTECTED_CONFIRM_REQUIRED`、`CONFIRMATION_STALE`、`SEND_NOT_CANCELLABLE`、`SEND_NOT_RESOLVABLE`、`SENT_UNKNOWN`、`RATE_LIMITED`。任何 4xx/5xx 不包含服务器原始错误文本。

| Method & path | 请求 / 响应关键字段 | 约束 |
| --- | --- | --- |
| `GET /bootstrap` | → `{account,bound,transport:{available,reason?},capabilities,settings,sync}` | 只读；未绑定 IAM 账号返回 `bound:false`，不泄露其他账号 |
| `POST /sync` | `{folderId?}` → `{started,syncToken}` 或同步结果摘要 | 每账号单在途；不替代读取授权 |
| `GET /folders` | → `{folders:[{id,name,role,unread?}]}` | 只返回当前 account |
| `GET /messages?folder=&cursor=&limit=` | → `{items:[{id,folderId,spamState,from,subject,snippet,receivedAt,hasHtml}],nextCursor}` | `limit` 默认 50 最大 100；`cursor` 为 `(received_at, message_id)` keyset 游标；读路径按 `participant-names` 只读补全裸地址显示名；`spamState` 仅受控枚举 |
| `GET /messages/:id` | → `{id,spamState,headersWhitelist,subject,bodyView:{kind:"html/text",viewRef},attachments:[]}` | HTML 经净化由同源沙箱 view 路由提供（`viewRef` 绑定当前账号不透明引用并校验 IAM）；读路径按 `participant-names` 只读补全 `from/to/cc` 裸地址显示名；不代理远程资源；V1 无附件正文 |
| `POST /drafts` | `{kind:"new/reply/forward",sourceMessageId?,to:[],cc:[],bcc:[],subject,text}` → `{draftId,revision,draftDigest}` | 纯文本；地址先做语法/规范化，重复拒绝；回复/转发引用为纯文本 |
| `GET /drafts/:id` | → Host 快照含 revision/digest + editable fields | 仅当前账号未取消草稿 |
| `PATCH /drafts/:id` | `{expectedRevision,patch:{...}}` → `{revision,draftDigest,warnings?}` | 原子 CAS；版本不符 `STALE_REVISION`；改题时附非阻塞 `warnings:['SUBJECT_BREAKS_THREAD']`；不自动发送 |
| `POST /drafts/:id/cancel` | `{expectedRevision}` → `{state:'cancelled',revision}` | 可恢复软取消；无硬删 |
| `POST /drafts/:id/send` | `{expectedRevision,expectedDigest,confirmationId?}` → `{kind:'job',sendJobId,state,warnings?}` 或 `{kind:'confirmation',confirmationId,challenges:["dlp_confirm","protected_recipients"],expiresAt,warnings?}` | 唯一创建发送作业入口；带 `confirmationId` 时转发至同一原子确认消费事务；先走 SendGate；失败不建 job |
| `POST /confirmations/:id/confirm` | `{expectedDigest}` → `{sendJobId,state}` 或错误 | 仅本人当前账号；原子校验 `draft.state='active'`、`revision`、`digest`、`protected_version`、`rule_set_version`、`expires_at > now`，任一不符返回 `CONFIRMATION_STALE`；单次消费 |
| `POST /confirmations/:id/cancel` | `{}` → `{state:'cancelled'}` | 幂等 |
| `GET /send-jobs/:id` | → `{sendJobId,state,cancelBefore?,draftId?,revision?,digest?,errorCode?,reconcile?,manualResolution?,resolvedAt?}` | 只读；不返回正文；不发网络投递 |
| `POST /send-jobs/:id/cancel` | `{}` → 新状态 | 仅 `pending_undo` 且 Host 时钟未到 `cancelBefore`；与到期领取竞态原子；已开始/未知不可取消 |
| `POST /send-jobs/:id/reconcile` | `{}` → `{state:"sent or sent_unknown",evidence?:"server_ack or sent_lookup",checkedAt}` | 只读、限频；状态写回须 `BEGIN IMMEDIATE` + `WHERE state='sent_unknown'`；绝不调用投递端口 |
| `POST /send-jobs/:id/resolve` | `{resolution:"confirm_sent/mark_failed/dismiss"}` → `{state,manualResolution,resolvedAt}` | 仅对 `sent_unknown` 生效（否则 `409 SEND_NOT_RESOLVABLE`）；`BEGIN IMMEDIATE` + `WHERE state='sent_unknown'`；写零正文审计，**绝不调用投递端口**或触发重发 |
| `GET /contacts/suggest?query=&limit=&context=` | → `{candidates,total,selfDept,frequentEmails,boundEmails,cooccurringEmails}` | `limit` 范围 `1..20`，`context` 最多 20 个已填收件人邮箱；`query` 非空执行 14 级排序检索，为空执行零输入共现/常用推荐；`Cache-Control: no-store`；仅扫描 `spam_state='clean'` 邮件与本账号本地发件记录 |
| `GET /contact-bindings` | → `{bindings:[{normalizedName,displayName,email,updatedAt}]}` | 仅返回当前账号显式姓名-邮箱绑定 |
| `PUT /contact-bindings` | `{displayName,email}` → `{normalizedName,displayName,email,replaced}` | NFKC 姓名规范化与邮箱校验；同事务写零正文审计（仅记计数，不记姓名与地址） |
| `DELETE /contact-bindings?name=` | → `{deleted:boolean}` | 与 `PUT` 共用 `normalizeBindingName(name)` 归一化；仅删除当前账号绑定（不存在时幂等返回 `{deleted:false}`）；写零正文审计 |
| `POST /contacts/oab/sync` | `{}` → `{started,syncedCount?,updatedAt?}` | 显式触发当前账号全量 OAB 刷新；每账号单在途；采用分页拉取与原子替换（见 §6 约束）；M0 不支持时返回 `TRANSPORT_UNAVAILABLE` 并保持纯本地排序可用 |
| `GET /signature` | → `{enabled,text,updatedAt?}` | 仅返回当前账号纯文本签名配置 |
| `PUT /signature` | `{enabled,text}` → `{enabled,text,updatedAt}` | 纯文本 Unicode NFC/LF 规范化，上限 `8192` UTF-8 字节；同事务写零正文审计（仅记启用态与字节长度，不记正文） |
| `GET /protected-recipients` | → `{status,version,recipients,available}` | 仅当前账号策略 |
| `PUT /protected-recipients` | `{expectedVersion,recipients:[address...]}` → `{version,status:'ready'}` | 完整替换+CAS；全部地址规范化；审计数量不记地址 |
| `POST /protected-recipients/reset` | `{confirm:true}` → `{status:'ready',version,recipients:[]}` | 仅损坏/不可用后的显式重建；重新 IAM，审计；无发送作业时可影响后续提交，不能撤销已建作业的既有确认（摘要重检会失效） |

未在表中列出的路由不注册。`GET /messages/:id/view` 作为同源沙箱文档路由可新增，只返回净化后 HTML 与 CSP，不接受任意 URL。客户端不计算 `draftDigest`、`spam_state`、规则判定、版本或取消时间。

## 6. SQLite V1 schema（`node:sqlite`，每 profile 插件数据根；租户/员工由 Host IAM 作用域另封装）

```sql
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE mail_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- schema_version 存 mail_meta；低于当前执行顺序迁移，高于当前拒绝启动（不降级/不猜）

CREATE TABLE account_binding (
  account_id TEXT PRIMARY KEY,
  employee_scope TEXT NOT NULL,
  mailbox_email TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  UNIQUE(employee_scope, mailbox_email)
);

CREATE TABLE mail_folder (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('inbox','sent','archive','spam','other','unknown')),
  PRIMARY KEY(account_id, folder_id)
);

CREATE TABLE mail_message (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  server_mid TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound','outbound')),
  spam_state TEXT NOT NULL CHECK(spam_state IN ('clean','spam','unknown')),
  spam_source TEXT NOT NULL CHECK(spam_source IN ('folder_role','server_classifier','none')),
  spam_rule_version TEXT NOT NULL,
  from_name TEXT,
  from_addr TEXT,
  to_json TEXT NOT NULL,
  cc_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  sent_at INTEGER,
  received_at INTEGER NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT,
  body_html_sanitized TEXT,
  raw_headers_whitelist_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  FOREIGN KEY(account_id, folder_id) REFERENCES mail_folder(account_id, folder_id)
);

CREATE INDEX mail_message_acct_state_dir_recv
  ON mail_message(account_id, spam_state, direction, received_at DESC, message_id DESC);
CREATE INDEX mail_message_acct_folder_recv
  ON mail_message(account_id, folder_id, received_at DESC, message_id DESC);

CREATE TABLE mail_draft (
  draft_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  state TEXT NOT NULL CHECK(state IN ('active','cancelled')),
  kind TEXT NOT NULL CHECK(kind IN ('new','reply','forward')),
  source_message_id TEXT,
  from_addr TEXT NOT NULL,
  to_json TEXT NOT NULL,
  cc_json TEXT NOT NULL,
  bcc_json TEXT NOT NULL,
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  thread_json TEXT NOT NULL DEFAULT '{}',
  draft_digest TEXT NOT NULL CHECK(length(draft_digest) = 71 AND draft_digest GLOB 'sha256:*' AND substr(draft_digest, 8) NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_draft_revision (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL REFERENCES mail_draft(draft_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(draft_id, revision),
  UNIQUE(account_id, draft_id, revision)
);

CREATE TABLE mail_protected_policy (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('ready')),
  version INTEGER NOT NULL CHECK(version >= 1),
  recipients_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_dlp_eval (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  rule_set_version TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('pass','block','confirm_required','unavailable')),
  hit_codes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(account_id, draft_id, revision) REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
);

CREATE TABLE mail_send_confirmation (
  confirmation_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  protected_version INTEGER NOT NULL,
  rule_set_version TEXT NOT NULL,
  challenges_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('valid','consumed','expired','cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(account_id, draft_id, revision) REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
);

CREATE TABLE mail_send_job (
  job_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL,
  rule_set_version TEXT NOT NULL,
  protected_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending_undo','ready','cancelled','expired_unsent','sending','failed_known','sent','sent_unknown')),
  cancel_before TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error_code TEXT,
  sent_at TEXT,
  reconcile_checked_at TEXT,
  manual_resolution TEXT CHECK(manual_resolution IN ('confirm_sent','mark_failed','dismiss')),
  resolved_at TEXT,
  FOREIGN KEY(account_id, draft_id, revision) REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
);

-- 同一草稿修订最多一个仍有效或已发出/未知的作业；取消、重启未尝试或已知未发出失败可重试
CREATE UNIQUE INDEX mail_one_effective_job_per_revision
  ON mail_send_job(account_id, draft_id, revision)
  WHERE state IN ('pending_undo','ready','sending','sent','sent_unknown');

CREATE TABLE mail_send_attempt (
  job_id TEXT PRIMARY KEY REFERENCES mail_send_job(job_id) ON DELETE RESTRICT,
  attempt_no INTEGER NOT NULL CHECK(attempt_no = 1),
  claimed_at TEXT NOT NULL,
  claim_token TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL CHECK(outcome IN ('in_flight','accepted','rejected_known','unknown')),
  attempt_correlation_id TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_sent_evidence (
  job_id TEXT PRIMARY KEY REFERENCES mail_send_job(job_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('server_ack','sent_lookup')),
  server_message_id TEXT NOT NULL,
  observed_at TEXT NOT NULL
);

CREATE TABLE mail_oab_contact (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  duty TEXT NOT NULL DEFAULT '',
  dept TEXT NOT NULL DEFAULT '',
  oab_id TEXT NOT NULL DEFAULT '',
  raw_oab_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, email)
);

CREATE TABLE mail_contact_binding (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE CASCADE,
  normalized_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, normalized_name)
);

CREATE INDEX mail_contact_binding_email ON mail_contact_binding(account_id, email);

CREATE TABLE mail_signature (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  text_body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE mail_audit_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  account_id TEXT NOT NULL,
  actor_event TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  code TEXT,
  job_id TEXT,
  draft_id TEXT,
  digest TEXT,
  count INTEGER,
  rule_set_version TEXT
);
```

约束语义：

- 每张消息/草稿/通讯录/绑定/策略/作业表通过 `account_id` 隔离；SQL 一律带 `WHERE account_id=?`，测试覆盖跨账号读取/修改/取消/确认为零命中。
- `mail_message.spam_state` 只由同事务 `SpamAuthority` 更新。文件夹角色是 `spam` → `spam`；`folderRole` 缺失或分类能力未确认 → `unknown`；`inbox/sent/archive/other` 且该能力已确认 → `clean`。状态变化时同一事务删除或失效该消息的派生摘要/缓存（V1 含 snippet 与收件人排序缓存）；不得继续使用旧 `clean` 片段进入任何非垃圾视图或收件人候选。
- `mail_oab_contact` 全量保留 Coremail OAB 返回的全部字段：结构化列保存 `email`、`name`、`mobile`、`duty`、`dept`（优先取规范化完整 `location` 组织路径，回退 `dept`，以支撑 5 级组织亲近度计算）与 `oab_id`，`raw_oab_json` 完整保存 OAB 原始返回的其余扩展属性（不裁剪、不丢弃）；按 `account_id` 隔离，账号解绑时经 `ON DELETE CASCADE` 自动清空，审计表仍严格零 PII（仅记录同步条数）。`ctx.llm` 为企业私有模型，**允许**在业务需要时按需传入 `mobile` 与 `raw_oab_json`；但仍**严禁**写入 `mail_audit_event` 或任何非授权外部出口。
- **OAB 分页拉取与原子替换**：`oab:listEx` 采用 `PAGE_SIZE = 500`、单页重试 `PAGE_ATTEMPTS = 3`（指数退避 `500 * 2^(attempt-1)` ms）、页间节流 `200ms`，并按 `account_id` 加单飞锁。全量分页先暂存内存，全部成功后才开单个短 `BEGIN IMMEDIATE ... COMMIT` 原子替换本账号旧快照（严禁持写锁执行分页网络请求）；任一页失败则中止并保留既有可用快照。
- **解绑与删除顺序（避免 `CASCADE`/`RESTRICT` 冲突）**：账号解绑默认软停用（`active = 0`）；若用户显式要求物理删除账号数据，必须在同一事务内自底向上显式删除 `mail_send_attempt` / `mail_sent_evidence` → `mail_send_job` / `mail_send_confirmation` / `mail_dlp_eval` → `mail_draft_revision` → `mail_draft` → 其余子表 → `account_binding`，严禁直接依赖 `DELETE FROM account_binding` 触发冲突级联。
- **签名快照与不可见 Unicode 净化**：`mail_signature` 仅在 `POST /drafts` 创建草稿时快照附加进 `mail_draft.text_body`（投递阶段严禁再读 `mail_signature`，确保签名 100% 经 `draftDigest` 与 DLP 扫描）。`html-sanitizer.mjs` 与 `participant-names.mjs` 读路径统一剥离零宽、Bidi 与标签控制字符（`U+E0000–E007F`、`U+E0100–E01EF`、`U+FE00–FE0F`、`U+FEFF`、`U+00AD`、`U+034F`、`U+200B–200F`、`U+202A–202E`、`U+2060`、`U+2066–2069`）。回复/转发草稿修改源主题时，`PATCH /drafts/:id` 与 `POST /drafts/:id/send` 附带非阻塞 `warnings: ['SUBJECT_BREAKS_THREAD']`。
- **排序缓存失效键**：14 层排序内存缓存按 `(account_id, dataEpoch)` 隔离，在 `mail_oab_contact` / `mail_contact_binding` / `mail_message` 写事务提交后递增 `dataEpoch`（不依赖易漏失效的 `COUNT(*) + MAX(updated_at)`）。
- **表定义风格说明**：V1 核心表沿用经典 SQLite 类型以兼容既有迁移测试夹具，独立增强模块 10 新增表启用 `STRICT` 模式；两者共享同一数据库文件、`foreign_keys = ON` 与 `account_id` 复合外键隔离。
- 草稿修订：`INSERT` 新 revision 与 `UPDATE mail_draft ... WHERE draft_id=? AND account_id=? AND revision=? AND state='active'` 必须在同一事务，影响行数=1。
- 受保护策略：账号绑定时与 `account_binding` 同事务 `INSERT ... status='ready',version=1,recipients_json='[]'`；读取失败/缺失非新绑定 → 不发空名单，不创建读取 bug 的默认策略，返回不可用。写入 `UPDATE ... WHERE version=?`；`reset` 仅用于损坏恢复且显式写审计。
- 作业唯一性由部分唯一索引 `mail_one_effective_job_per_revision` 保证：同一草稿修订最多一个有效/有最终结果的作业；用户取消（`cancelled`）或重启未领取（`expired_unsent`）后可显式重新发起发送，Host 重算摘要并重新确认，创建新 `job_id`，旧作业和旧 attempt 永不复活或删除。发送确认消费、作业创建、审计写入同事务。`mail_send_attempt` PK 是 `job_id`，每个作业只插入一次，不删除。
- 所有时间由 Host 注入 UTC 时钟；Client 倒计时只显示。

## 7. 摘要、DLP 与单一确认

### 7.1 `draftDigest`（唯一实现）

`canonical = RFC 8785 JCS(UTF-8 JSON)`；`draftDigest = "sha256:" + lowercase(SHA-256(canonical))`。参与摘要的对象只含下列键，顺序由 JCS 固定；不加入 row id、时间戳或界面文案：

```json
{
  "schema": "fmail-draft-digest-v1",
  "employeeScope": "<Host-issued opaque scope>",
  "accountId": "<opaque account_id>",
  "from": "lowercase trimmed mailbox",
  "to": ["mailbox"],
  "cc": ["mailbox"],
  "bcc": ["mailbox"],
  "subject": "NFC string",
  "text": "NFC string with LF line endings",
  "kind": "new|reply|forward",
  "sourceMessageId": "opaque or null",
  "thread": {"inReplyTo": "string|null", "references": ["header-id"]},
  "attachments": []
}
```

V1 `attachments` 恒为空数组；任何附件输入拒绝。邮箱地址只做 RFC 基本解析后的 lowercase/trim（不把显示名纳入比较）；主题/正文做 Unicode NFC 与 CRLF→LF；不裁剪正文语义空白，不改变 Unicode 内容。`from/to/cc/bcc` 保持用户提交顺序；重复规范化地址校验拒绝。审批/确认/作业/重检以 Host 从权威草稿重新计算的 digest 为准，Client 只能原样送回期望值；不匹配返回 `STALE_REVISION` 或 `CONFIRMATION_STALE`。固定测试向量须覆盖地址大小写、Unicode 组合字符、换行、顺序、线程头、字段缺失；具体向量在实现测试中固化。修改 digest 算法必须升 schema 并递增迁移版本。

`ruleSetVersion = "sha256:" + SHA-256(JCS({schema:"fmail-dlp-rules-v1", rules:[{id,severity,source,pattern,flags}]}))`，由 Host 对 `compileContentRules(extra=[], 'org')` 结果计算。V1 不接收用户自定义规则；`extra` 仅可由 Host 受信部署注入（不得从 Client/模型参数来）。

### 7.2 发送内容检查

- 输入是完整、当前、同账号的草稿快照的纯文本字段 `{subject,text}`，由 Host 从数据库读取；不以 Client 传来的 HTML/摘要替代。
- `scanPayloads(compiled.rules, [{field:'subject',text:subject},{field:'text',text:text}], {maxBytes: 262144})`。`hard` 非空 → `DLP_BLOCKED`。`confirm` 非空且无 hard/skip/truncated/失败 → `DLP_CONFIRM_REQUIRED`，确认绑定 `draftDigest + ruleSetVersion + 命中规则ID集合`。`skipped`（含 binary/truncated）或编译/执行异常/超限 → `SAFETY_UNAVAILABLE` 并按安全事件计数；不得降级为通过。`soft` 只记录类别计数与结果。命中的原文只以共享规则 `redactExcerpt` 的占位形式进入受控 UI，不进审计/日志。
- 附件不在 V1，故无附件内容/名称检查；用户不得通过隐藏字段或 `bcc` 夹带内容越过模式校验。拒绝未知字段、超过 262144 字节的正文、非纯文本字段。
- 受保护收件人检查与 DLP 在同一 SendGate 事务阶段完成；任一命中产生 `ProtectedConfirmRequired`/`DlpConfirmRequired` 的 **一个** `confirmationId`，挑战列表显示受保护地址与脱敏 DLP 类别。确认由用户在 Host UI 显式点击，绑定上表全部字段，TTL 5 分钟，一次消费。无第二套 `forge-policy` 确认卡，因为 V1 不登记任何 `mail.*` 工具动作。
- 共享引擎的规则变更由包版本带来；规则版本、命中类别、结果和摘要前缀进审计，不记正文/地址/原文。发送确认是业务授权，不等于“内容安全已保证”。

### 7.3 收件人 14 级确定性多信号排序算法

Host `ContactsRankingEngine` 为 `GET /contacts/suggest` 提供唯一排序权威，Client 不重复计算分值：

1. **候选源与垃圾隔离**：合并本账号 `mail_oab_contact`、`mail_contact_binding`、`mail_message`（**仅限 `spam_state = 'clean'`** 的收发件人）与本地发件历史（`mail_draft` / `mail_send_job`，用于补齐已发邮件副本缺失的 `Bcc`）。按规范化小写邮箱去重，排除本人邮箱。
2. **文本与拼音匹配分**：中文姓名精确 `100` / 前缀 `95` / 包含 `85`；查询含 ASCII 字母时启用 `pinyin-pro`（支持多音字、生僻字全拼与首字母），全名覆盖 `92` / 前缀 `82` / 中段 `72`；邮箱前缀精确 `78` / 前缀 `68` / 邮箱包含 `50`；岗位或部门包含 `40`。
3. **时间衰减与群发衰减（历史常用分）**：扫描本账号 `direction = 'outbound'` 且 `spam_state = 'clean'` 的发件记录及本地发送作业，角色权重 `To = 1.0`、`Cc = 0.45`、`Bcc = 0.3`，单封邮件乘以群发人数衰减 `1 / sqrt(N)` 与 30 天半衰期衰减 `0.5 ^ (ageDays / 30)`（无日期兜底 `0.15`）；活跃阈值 `≥ 0.5`。
4. **同组共现分（当前上下文）**：对收件人数在 `2..20` 之间的历史发件（仅取 `To`/`Cc`，排除 `Bcc` 与本人），按 `sqrt(wA * wB) * (1 / (N - 1)) * decay` 累加成对共现权重，与请求 `context` 中已填收件人求共现和；活跃阈值 `≥ 0.5`。`query` 为空（零输入聚焦）时直接按共现分与历史分返回推荐列表。
5. **5 级组织架构亲近度（有 OAB 时生效）**：将当前用户与候选人的 `dept` 按 `/` 切分为路径段，依次计算最长公共前缀长度 `orgLcp`、是否具组织路径 `hasOrg`、树距离 `orgDistance = (selfLen - lcp) + (candLen - lcp)` 与部门顺序 `orgOrder`，并派生关系标签（`本部门`/`下级部门`/`上级部门`/`同级部门`）。无 OAB 数据时该维度自然归零，平滑退化为纯本地历史 + 显式绑定排序。
6. **14 级确定性决胜顺序**：`matchScore ↓ → boundMatch ↓ → cooccurrenceActive ↓ → activeCooccurrenceScore ↓ → historyActive ↓ → activeHistoryScore ↓ → orgLcp ↓ → hasOrg ↓ → orgDistance ↑ → orgOrder ↑ → cooccurrenceScore ↓ → historyScore ↓ → name.length ↑ → order ↑`。
7. **性能与重名安全不变量**：`mail_message` 行数 `≤ 20,000` 全量扫描，超限时仅扫最近 `5,000` 条；内存维护 60s TTL 缓存，按 `(account_id, dataEpoch)` 隔离并在 `mail_oab_contact` / `mail_contact_binding` / `mail_message` 写事务提交后递增 `dataEpoch` 自动失效。重名歧义与绑定命中判定必须在 `limit = 20` 截断**之前**基于全量候选集完成。

## 8. 状态机与崩溃恢复

### 8.1 `Draft.state`

`active`（可读写）→ `cancelled`（软取消，终态；可新建/恢复副本，不物理删除）。修订只增不减；所有写都 CAS。

### 8.2 `SendConfirmation.state`

`valid` → `consumed` | `expired` | `cancelled`；仅 `consumed` 的同一事务可创建 `SendJob`。过期/内容变更/账号切换/重复消费全部拒绝。重放同一幂等请求仅返回已建 job（若有），否则 `CONFIRMATION_STALE`。

### 8.3 `SendJob.state`（规范名；UI 中文映射单列）

| 状态 | 进入条件 | 允许迁移 | 说明 |
| --- | --- | --- | --- |
| `pending_undo` | 发送确认通过且 `cancelBefore > now`；固定/默认窗口由 Host 配置 | `ready`（到点）/`cancelled`（用户取消成功）/`expired_unsent`（启动时未领取） | 不产生网络请求；`cancelBefore = created_at + undoDelayMs`（0 则直接 `ready`）。正常在线进程到点进入 `ready`；重启不补发 |
| `ready` | 初始窗口为 0 或 Host 到点事务 | `sending`（唯一领取）/`expired_unsent`（启动时未领取） | 只能被调度器原子领取一次；启动时尚未领取的作业转 `expired_unsent`，不追补投递，用户须显式重新发送 |
| `sending` | 领取事务写入 `mail_send_attempt` 并提交后，持 token 调用投递 | `sent` / `failed_known` / `sent_unknown` | 进程在调用前/中/写回前死亡，启动恢复把遗留 `sending` → `sent_unknown`；不重投 |
| `cancelled` | 仅从 `pending_undo` 且时钟 < `cancelBefore` 原子迁移 | 终态 | 与到期任务竞态只一个成功；不改写草稿；已投递不可取消 |
| `expired_unsent` | 插件启动时仍为 `pending_undo`/`ready` 且没有 attempt | 终态 | 证明本作业从未调用投递端口；不产生成功/失败暗示，不复用旧作业；用户显式重新发送生成新确认/新 job |
| `failed_known` | 传输明确返回服务器未接受且证明未提交，错误可分类 | 终态 | 不得用它掩盖超时/丢响应；可让用户重写新草稿/新请求，不重用旧 attempt |
| `sent` | 投递响应明确接受并持久化（或对账强证据） | 终态 | 接受不等于到达/已读；UI 只显示已交服务器 |
| `sent_unknown` | 超时、连接丢失、响应损坏、启动恢复遗留 `sending` 或无法证明 | 强证据 → `sent`；或人工核销（`confirm_sent → sent`、`mark_failed → failed_known`、`dismiss → sent_unknown`） | 自动对账绝不转 `failed_known`/不重投；人工核销仅记录 `manual_resolution` 与 `resolved_at`，不写入代表服务端强证据的 `mail_sent_evidence`，也不调用 `DeliveryPort` |

- 取消与到期领取用 `BEGIN IMMEDIATE` 单写事务；任务状态更新带 `WHERE state=...`，调度器的领取 `UPDATE mail_send_job SET state='sending' ... WHERE state='ready'` 影响行数=1 才插入 attempt/调用。`claim_token` 隔离子进程/重复定时器。
- 投递调用必须只收到 `job_id/draft snapshot + attempt token`；返回归一为 `accepted(serverRef?) | rejected_known(code) | unknown`。传输适配器不自行重试；无自动重发/重排队路径。启动恢复与正常调度必须先对同一账号库串行执行：任何未完成网络操作的 `sending` → `sent_unknown`，任何没有 `mail_send_attempt` 的 `pending_undo/ready` → `expired_unsent`，然后才允许新的显式请求。
- 投递**完成后**必须把 `mail_send_attempt.outcome`、`mail_send_job.state`、必要证据（`mail_sent_evidence`）与完成审计在同一事务提交。若网络已接受但进程在写回/提交前崩溃或提交失败，attempt 仍为 `in_flight`，启动恢复按 `sending → sent_unknown` 处理，不能凭内存结果补写 `sent`；后续只能经只读对账的强证据转 `sent`。
- **结果核对**：`POST reconcile` 仅对 `sent_unknown` 且传输声明有 Sent 查询/关联能力时调用只读接口；匹配依据必须是服务端返回的保存 ID 与尝试记录，或受支持的唯一关联标识。发现确切已保存证据 → `sent`；没找到或失败 → 仍 `sent_unknown`，绝不判断“未送达”或再次发送。V1 无可信的关联能力时不提供自动转 sent，仅显示未知。核对有 30s 超时/每 5 分钟一次/每账号单在途上限，结果写证据表。

## 9. 配置契约（Host 读取并下发给 Client 只读快照）

| key | 层级 / 默认 | 类型与范围 | 生效 / 失败 |
| --- | --- | --- | --- |
| `mail.sync.intervalSec` | 插件 Host 配置，默认 `60`；允许 15–3600 整数 | 只影响后台只读同步间隔；不保证准点 | 下一轮调度生效；无效值拒绝保存并保留旧值；未实现实时推送，不承诺即时 |
| `mail.oab.syncIntervalSec` | 插件 Host 配置，默认 `21600`（6 小时）；允许 3600–86400 整数，失败退避 `1800` | 只影响低频全量 OAB 刷新 | M0 未声明 OAB 能力或同步失败时平滑降级为纯本地历史 + 绑定排序，不阻断写信 |
| `mail.send.undoDelayMs` | 本地用户设置（Host 持久化/校验），默认 `4500`；允许 0–10000 整数 | 只用于创建 job 时计算 `cancelBefore`，已有 job 不变 | 新作业生效；Client 不可自行改；0 时无 `pending_undo`，任何已建 `ready/sending` 不可取消 |
| `mail.dlp.maxPayloadBytes` | 构建/部署常量，V1 固定 `262144`，不暴露用户开关 | 扫描预算必须等于共享常量/约束；超限/truncated fail-closed | 不能关闭 DLP；规则加载失败阻断发送 |
| `mail.protectedPolicy` | Host 内置，默认 ready 空名单；无过期 | 无 TTL；损坏由 reset 显式恢复 | 初始化失败阻断发送；不向用户索要初始化点击 |
| `settings.section order` | 固定 `58`（当前占用的 25/29/50/55/60 之间） | 整数，唯一 | 注册冲突按 Host 槽位错误失败，不静默覆盖 |
| `ui.listWidth` | CSS 容器约束，行为级预算见模块 2 §1.2；非安全配置 | 1280×800 ≥5 行、阅读区 ≥68% | 设计目标是验收目标，实测记录建包后回写；不作为数据权限 |

不新增其他可改变安全门禁的暗开关。没有备份/整库恢复计划：V1 的持久化事实为本地可重建邮件缓存与不可重建的本地草稿/审计/作业；卸载默认提示保留或清理，清理由用户显式选择。

## 10. V1.0 验收（全部是待执行目标；归一到唯一里程碑）

| ID | 里程碑 | 可观察通过标准 |
| --- | --- | --- |
| V1-M0-01 | M0 | 宿主认证桥获批准版本：受控账号登录/读取/发送、会话失效/换号/注销/取消/超时分类均有测试证据；无批准版本时插件 `transport.available=false`、发送与同步禁用，不伪成功 |
| V1-M1-01 | M1 | 包仅注册真实槽位/路由与上述 allowlist；无工具、Skill、llm、附件、模板、规则工作台路由/入口；CSS `.fmail-root` 隔离与 `prefers-reduced-motion` 限定 root；`settings.order=58` |
| V1-M1-02 | M1 | 列表/阅读在默认数据规模下 1280×800 同屏 ≥5 行且阅读区目标 ≥68%；远程资源阻断、无 `allow-same-origin`、IME/焦点/纯键盘可用；空间数值以模块2真值表/test解析值为准 |
| V1-M1-03 | M1 | 草稿 CAS、digest 固定向量、受保护默认 ready 空策略、策略变更 409、DLP hard/confirm/skip/truncated、确认过期/摘要漂移/跨账号/重复消费拒绝；无 `expires_at` 停摆 |
| V1-M1-04 | M1 | `undoDelayMs=0/4500/10000` 的取消竞态、重复点击/重放只一作业、重启不补发、`sending` 崩溃投影 `sent_unknown`、未知对账只读不重投、只读对账未命中仍未知；无正文/地址/主题/文件夹名入审计 |
| V1-M1-05 | M1 | 测试命令可重复；所有 IPC/日志/路由输入验证、错误不泄原文/凭据；无真实网络依赖 |
| V1-M1-06 | M1 | 收件人 14 级排序确定性、30 天半衰期/角色权重/群发衰减/同组共现/零输入推荐、5 级组织亲近度、`pinyin-pro` 匹配、显式绑定、全量判歧义后截断、垃圾邮件零污染候选、跨账号隔离，以及无 OAB 时平滑降级纯本地排序均通过单测与集成测试 |
| V1-M1-07 | M1 | 读路径 `participant-names` 只读补全裸地址（`OAB → 绑定 → clean 来信历史`，服务端显示名优先、不回写库、单批 `≤200`）；纯文本签名 `mail-signature` 支持启用/停用、幂等单次附加（不重复附加、不误改引用区）且一并纳入 `draftDigest` 与 DLP 扫描 |
| V1-M2-01 | M2 | 仅 M0 批准接口的真实 Coremail 适配器通过同步/读取/发送/取消/未知核对（及可选 OAB 全量只读同步）受控测试；失败关闭、无自动重试；包与启用审批通过后才随包 |

阶段“完成”只能回写为实际执行通过；M0 未通过时 M2 及默认启用保持未完成，不以 UI 原型、FakeTransport 测试或本设计文档替代。
