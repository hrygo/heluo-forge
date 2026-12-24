# 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案 |
| 版本 | V3.0.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前仓库尚未建立 `@heluo/forge-plugin-mail` 包，也无宿主 Coremail 认证适配、插件测试或实机记录。本方案、空间预算、验收项与离线原型均为待实现目标，不代表已实现或门禁通过。V1.0 实施合同与准出标准唯一以[模块 8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)为准。 |
| 模块状态 | V1 核心模块（模块 1/2/3/6/8）：正式发布（待建包实现）；独立原生增强（模块 10）：正式发布（依赖 V1 基线）；后 V1 模块（模块 4/5/7/9）：非 V1 规划存档（不参与 V1.0 实施与验收） |

> **方案定位**：本文定义小原邮件从独立 WebUI/桥接形态演进为 DSH 原生插件（`@heluo/forge-plugin-mail`）的顶层架构。**当前唯一进入建包与验收承诺的范围是 V1.0 基础邮件闭环**：单账号列信、安全读信、纯文本写信、Host `SendGate`、受控传输端口与最小持久化。Today 工作台、待办、知识卡片、优先级规则、生态联动、原生 Agent 工具/Skill 与扩展数据模型均归入后 V1 规划存档，后续须各自独立立项与评审，不自动继承 V1 范围。

## 1. 建设背景、目标与范围

### 1.1 要解决的三个核心问题

1. **宿主融合割裂**：独立邮件 WebUI 与桌面助手分属两套界面，无法复用 DSH 的主题、样式与导航体系。V1.0 只通过 DSH 公开槽位挂载原生面板，不修改任何宿主源码。
2. **高密度阅读体验不足**：在 `1280×800` 视口且宿主侧栏展开（`224px`）的原生壳内，界面需要兼顾窄列表浏览与宽阅读区读信。V1.0 设定明确的可测目标：同屏至少完整呈现 5 行邮件摘要，阅读区净宽占比 `≥ 68%`。完整空间预算与断点定义统一维护在[模块 2](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md) §1.2，其余文档只引用、不重复计算。
3. **发信安全边界分散**：V1.0 由 Host 唯一负责草稿摘要计算、内容 DLP 检查、受保护收件人核验、发送确认、投递作业调度与零正文审计。任意安全环节不可用时系统执行失败关闭（fail-closed），对结果未知的投递绝不伪装成功、绝不自动重投。

### 1.2 全局硬约束

- **零修改 DSH 宿主源码**：插件只使用锚定 `.dsh-version` 的真实公开槽位：`sidebar.panellist`、keyed `main`（`key: 'forge-mail'`）、`settings.section`，以及可选的 `sidebar.panellist.trailing`、`settings.section.icon`、`shell.overlay`；不虚构 `main.workspace`、`settings.sections`、`copilot.dock` 或未核验的 Client API。
- **样式与容器隔离**：插件所有 CSS 选择器统一以 `.fmail-root` 为根，类名使用 `.fmail-*`，容器查询命名为 `fmail-root`、`fmail-mailbox-list`、`fmail-detail`；自适应宽度采用容器相对单位 `cqi`（不用 `vw`）；颜色全部映射宿主 `--dsw-*` 语义 Token，禁止裸写 Hex/`rgb()`/`rgba()`；图标统一采用 `16×16` 线性 SVG（`currentColor`），禁用功能性 Emoji。
- **交互与快捷键边界**：V1.0 不含搜索，`/` 不绑定动作，也不劫持宿主 `⌘K`/`Ctrl+K`；`⌘Enter`/`Ctrl+Enter` **只保存本地草稿**，不创建确认或发送作业；`发送` 仅响应显式按钮点击；`Esc` 严格按[模块 1 §5.2](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md#52-快捷键唯一-v1-列表) 的唯一顺序收口；输入法（IME）合成态下不拦截快捷键。
- **Host 唯一权威**：Host 唯一产生并持久化草稿修订、`draftDigest`、受保护收件人策略、`spam_state`、DLP 判定、发送确认、发送作业、对账证据与零正文审计；Client 只渲染 Host 快照并提交期望版本号，不自行裁决权限、摘要、取消窗口或发送成功状态。
- **失败关闭与证据诚实**：当共享内容规则不可用、扫描不完整、受保护策略损坏、IAM 失效或传输结果不明时，Host 拒绝发送且不生成派生结果，并严格区分“已知未接受（`failed_known`）”与“结果未知（`sent_unknown`）”。文档不将待实现目标写成已建包或已验收结论。

### 1.3 架构取舍与 V1.0 范围边界

| 备选方案 | 评估结论 | 决策 |
| --- | --- | --- |
| 继续演进 `032G` iframe 桥接 | 复用既有 WebUI 最快，但状态权威与发送审批分裂在两端，无法收敛 Host 唯一权威问题 | 否决作为终态；与 `032` 的过渡关系不进入 V1.0 |
| 内嵌现有 WebUI 并渐进替换 | 初期改动小，但长期并存两套身份与权限桥，维护成本高 | 不选为终态；若后续需灰度迁移，另立迁移方案 |
| 原生壳内整体复制上游全量功能 | 会一次性引入 Today/知识/规则/CLI/工具等多个高耦合域，阻塞核心安全收发落地 | 否决整体重写；未来按域独立立项，优先评估纯领域逻辑共享 |
| **先交付 V1.0 最小安全收发闭环** | 直接解决宿主融合、高密度阅读与发信安全三个核心问题，并允许在无真实认证桥时先离线验证安全核心 | **采用** |
| 将宿主认证桥与插件同批交付 | 依赖宿主源码与安全团队排期，当前尚未立项且无公开契约 | 单列为外部 `M0` go/no-go 门禁；`M0` 未过不打包、不默认启用 |

**V1.0 明确不包含以下能力**：AI 改写与模型调用（`ctx.llm`）、主对话草稿/剪贴板交接、发后撤回审批、附件上传下载与内嵌图片、今日工作台、邮件待办、知识卡片、优先级规则与历史重算、本地/服务端搜索（FTS）、邮件模板、原生 Agent 工具/Skill（含 Agent `contacts_lookup` 工具）及旧 CLI 清理门禁、DOP/Gitee/专家生态联动。收件人 14 级排序、显式姓名绑定与全量 OAB 通讯录本地缓存已纳入 V1.0 Host WebUI 写信闭环（见模块 3/6/8）。模块 4/5/7/9 不属于 V1.0 基线，作为后续独立立项的规划存档。

### 1.4 全局详细设计原则：既有资产继承与 DSH 原生融合创新

各子模块在开展详细设计与建包实现时，统一遵循“**盘点继承 Zy-Mail 既有高价值资产 → 彻底剥离外部通道与历史兼容债务 → 结合 DSH 宿主能力做原生融合创新**”三步法，避免另起炉灶重复踩坑，也避免机械照搬独立应用形态：

| 模块 | 继承 Zy-Mail 既有高价值资产 | 明确剥离的历史包袱 | DSH（小原 Work）原生融合创新 |
| --- | --- | --- | --- |
| **模块 1 壳层与导航** | 快捷键速查（`HotkeysHelpModal`）、IME 合成态防误触、非侵入同步状态反馈（`SyncStatusWidget`） | 独立桌面壳状态条、独立更新弹窗、自绘主题与独立侧边栏 | 零修改挂载 DSH 公开槽位，全面映射 `--dsw-*` 语义 Token 与 `cqi` 容器查询，融入宿主状态与快捷键体系 |
| **模块 2 列表与阅读** | 线索聚合与主题归一化（`thread-resolver` / `thread-subject-advisory`）、通讯录反查显示名（`participant-names`，V1.0）、分页-水位解耦与线索时间轴 | 本地 Bayes 启发式垃圾分类（`spam-bayes-store`）、旧双态迁移投影 | `1280×800` 原生壳内阅读区净宽 `≥ 68%`、无 `allow-same-origin` 沙箱净化，并原生内嵌模块 10「晨报研判」卡 |
| **模块 3 写信与发送安全** | 14 级收件人排序与 `RecipientPicker`（含全量 OAB 与显式绑定，V1.0）、发前预警（`mail-draft-preview-warnings`）、受保护收件人、纯文本签名（`mail-signature`，V1.0）与后 V1 模板校验 | 独立写信弹窗路由、手写局部正则敏感词表、非原子草稿覆盖 | 与 `@heluo/forge-core-policy` 共享 DLP 与 Host `SendGate` 单一确认合流，预留主对话 AI 起草到草稿修订的强绑定交接 |
| **模块 4 工作台与规则** | 中文搜索归一化与相关性排序（`search-normalize` / `search-ranking`）、确定性规则与历史重算回执（`priority-rule-history`）、稍后提醒、安全附件读取（`agent-attachment-read`） | Obsidian/飞书外部同步字段、影子重放表与旧管线 | 邮件待办与知识卡片原生对接 DSH `forge-hindsight` / `forge-ontology` 与主对话，而非孤立小工具箱 |
| **模块 5 企业生态联动** | 邮件上下文一键唤起 AI（`AgentPromptAction`）、发件人画像头（`ContactHeader`） | 剪贴板硬拷贝与外部独立跳转桥接 | 直接复用同底座的 `forge-devops`、`forge-gitee`、`forge-experts` 与主对话上下文流转 |
| **模块 6 安全、同步与传输** | Coremail HTTP 协议契约（`coremail-gateway`）、单次投递幂等与 `SENT_UNKNOWN` 强证据对账（`mail-delivery-reconcile`）、退避抖动与 OAB 低频调度（`sync-scheduler`） | 自建浏览器/CDP/`safeStorage` 抓 Cookie、`api-session.<shellId>.json`、旧 CLI 子进程 | 凭据收口 M0 `HostCoremailSessionPort` + `ctx.iam`，内容安全复用共享策略包，审计严格零正文闭集 |
| **模块 7 原生工具与 Skill** | 预算受控的 Agent 读模型与分页游标（`agent-mail-query` / `agent-context-bundle`）、防幻觉与发送安全指令 | 50+ 零散 CLI 子命令、手工 `send_commit` 绕过路径 | 通过 DSH `ctx.tools.register` + `ctx.skills` 随包交付，写动作强制接入宿主 HITL 问答确认卡 |
| **模块 8/9 合同与存储** | 不可变草稿修订、`draftDigest` 强绑定、部分唯一索引防重投、全量 OAB 与显式绑定表 | Zy-Mail 97 张历史表中的 `workspace_migration_*`、`*_next`、`pipeline_*` 等迁移债务 | 收敛为 V1 16 张表（+ 模块 10 的 3 张 `STRICT` 表），`account_id` 强隔离，原生运行于 `node:sqlite` + WAL |
| **模块 10 原生每日晨报** | `local-briefing` 确定性预处理、`daily-view-model` 纯函数层（倒金字塔 + P2 风险提级 + 6 级行动排序 + 期限冲突检测）、晨报抽屉与读信研判卡（模块 10） | Obsidian 归档、飞书卡片 2.0、`lark-cli` 与 `patrol` 旧管线 | 融合 DSH 原生定时任务、`ctx.llm` + `ContextEgressGate`、主对话消息推送与宿主桌面通知 |

## 2. 一主多子文档索引

本方案采用“**1 份总纲主文档 + 5 份 V1 核心子文档 + 1 份独立原生增强模块（模块 10） + 4 份后 V1 规划存档**”结构。若主文档或模块 1/2/3/6 与模块 8 存在条文冲突，V1.0 范围内一律以[模块 8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)为准。

### 2.1 V1.0 核心文档（正式发布；建包基线）

| 编号 | 文档 | 版本 | 状态 | V1.0 职责 |
| --- | --- | --- | --- | --- |
| `040` | 本文件（总纲主文档） | `V3.0.0` | 正式发布 | 顶层问题、架构取舍、全局约束、文档地图与唯一交付路线 |
| `040A` | [模块 1：DSH 宿主外壳融合、Design Tokens 与导航](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md) | `V2.2.0` | 正式发布 | 真实槽位装配、CSS 隔离与 Token 映射、键盘与焦点规范 |
| `040B` | [模块 2：高密度邮件列表与安全阅读](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md) | `V2.3.0` | 正式发布 | 空间预算唯一真值、高密度列表、Host HTML 净化与无脚本沙箱 |
| `040C` | [模块 3：专注写信与发送安全](xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md) | `V3.0.0` | 正式发布 | 纯文本写信、Host 草稿修订、受保护收件人、`SendGate` 与状态展示 |
| `040F` | [模块 6：安全、同步与传输](xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md) | `V3.0.0` | 正式发布 | IAM 准入、M0 宿主认证前置、传输端口剖面、共享 DLP 与零正文审计 |
| `040H` | [模块 8：V1.0 基础邮件闭环实施合同](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md) | `V1.0.0` | 正式发布 | **V1.0 唯一实施权威**：权威模型、文件边界、HTTP API、SQLite DDL、摘要/状态机、配置与验收 |

### 2.2 独立原生增强模块（依赖 V1.0 基线，独立排期）

| 编号 | 文档 | 版本 | 状态 | 职责说明 |
| --- | --- | --- | --- | --- |
| `040J` | [模块 10：原生每日晨报与研判工作台](xiaoyuan-mail-native-integration/10-native-daily-briefing.md) | `V1.0.0` | 正式发布（独立增强） | 原生每日晨报预处理、统一视图模型、DSH 定时任务、主对话推送、`ctx.llm` 研判与 WebUI 晨报抽屉/读信卡（不含 Obsidian/飞书外部通道） |

### 2.3 后 V1 规划存档（不参与 V1.0 实施与验收）

| 编号 | 文档 | 版本 | 状态 | 存档说明 |
| --- | --- | --- | --- | --- |
| `040D` | [模块 4：今日工作台与知识／附件／规则工作台](xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md) | `V2.1.1` | 非 V1 规划存档 | Today、待办、知识卡片、附件中心、FTS 检索与确定性规则；需独立立项 |
| `040E` | [模块 5：企业生态联动与发件人域名提示](xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md) | `V2.1.1` | 非 V1 规划存档 | DOP/Gitee 只读联动、主对话交接与本地域名提示；需独立立项 |
| `040G` | [模块 7：DSH 原生工具与随包 Agent Skill](xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md) | `V0.4.0` | 非 V1 规划存档 | 10 个原生工具、随包 Skill 与旧 CLI 剪裁；需从域模型重新论证 |
| `040I` | [模块 9：SQLite 本地数据模型扩展设计](xiaoyuan-mail-native-integration/09-sqlite-data-model.md) | `V0.2.0` | 非 V1 规划存档 | 承接模块 4/5/7 扩展域的 19 张 `STRICT` + 1 张 `FTS5` 扩展模型；V1 存储以模块 8 为准 |

模块 4/5/7/9 均在篇首声明非 V1 存档状态。其中的旧阶段编号、工具计数、模板、AI 能力、整库备份与历史重算内容不构成本次 V1.0 规范；后续重新激活前，必须按新业务问题修订并通过独立评审。

## 3. 核心架构与安全闭环

### 3.1 分层链路

```text
React WebUI（.fmail-*，含 RecipientPicker）
  ──▶ Host HTTP 路由（/mail/v1，逐请求校验 IAM 与账号作用域）
        ──▶ V1 领域服务（SendGate / SendCoordinator / Drafts / ContactsRanking / OabSync / Protected / SpamAuthority / MailDlp）
              ──▶ 插件 SQLite（WAL + foreign_keys） + TransportPort
                    ──▶ M0 宿主认证端口（HostCoremailSessionPort） ──▶ Coremail
```

V1.0 不接入 `ctx.tools`、`ctx.skills`、`ctx.llm` 或主对话输入接缝，也不调用旧 Zy-Mail CLI。内容检查直接复用 `@heluo/forge-core-policy` 既有导出函数，不修改该包，也不登记 `mail.*` 策略动作。

### 3.2 垃圾判定、DLP 与单一发送确认

- **垃圾权威（`SpamAuthority`）**：`SpamAuthority` 是 `spam_state` 的唯一写入者，只依据传输层提供的受信任文件夹角色或服务端显式分类写入 `clean`、`spam` 或 `unknown`。服务端标记为 `spam` 时写入 `spam`；M0 确认具备分类能力且位于非垃圾文件夹时写入 `clean`；角色缺失或分类能力未确认时写入 `unknown`。`isSpam === false` 仅是 `spam_state === 'clean'` 的只读别名，`unknown` 不满足非垃圾条件，也不代表内容可信。V1.0 仅如实反映服务端分类，不提供用户手动标垃圾/移出操作。
- **共享引擎 DLP（`MailDlp`）**：每次发信前，Host 从数据库重建完整纯文本草稿快照，调用 `@heluo/forge-core-policy` 的 `compileContentRules([], 'org')` 与 `scanPayloads`（固定 `262144` 字节预算）。命中 `hard`、`skipped`/截断或规则加载失败时直接阻断；命中 `confirm` 时要求用户在 Host UI 完成一次确认；命中 `soft` 时仅记审计计数。插件不另建第二套正则表或严重度算法。
- **单一确认记录（`mail_send_confirmation`）**：当 DLP `confirm` 或受保护收件人名单命中时，Host 生成唯一确认记录，强绑定当前员工、账号、草稿修订、`draftDigest`、受保护策略版本、规则集版本、挑战列表与 5 分钟 TTL，并在 Host UI 显式确认后单次消费。任一绑定字段变化或过期均使旧确认失效。

### 3.3 发信状态机、取消窗口与未知对账

1. **创建作业**：Host 在单个 `BEGIN IMMEDIATE` 事务中依次完成 IAM、草稿 CAS、受保护名单、DLP 与（必要时的）发送确认消费，然后创建 `mail_send_job`。当 `mail.send.undoDelayMs > 0`（默认 `4500ms`，允许 `0–10000`）时，作业进入 `pending_undo` 并记录 `cancelBefore = created_at + undoDelayMs`；当延迟为 `0` 时，作业直接进入 `ready`。代码与接口统一采用模块 8 的小写下划线规范状态名，界面只展示对应中文文案。
2. **取消与唯一投递**：仅当作业处于 `pending_undo` 且 Host 时钟早于 `cancelBefore` 时，用户才能取消作业；取消请求与到期调度在同一 SQLite 写事务中串行竞争，至多一方成功。唯一调度器在 `BEGIN IMMEDIATE` 事务中领取 `ready` 作业，插入唯一 `mail_send_attempt` 行并将状态原子更新为 `sending`，提交事务后再调用 `DeliveryPort` 一次。
3. **保守结果与崩溃恢复**：服务器明确接受并持久化回执时转为 `sent`；服务器明确拒绝且证明未提交时转为 `failed_known`；遇到超时、断连、响应损坏或进程在 `sending` 阶段崩溃时一律转为 `sent_unknown`，永不自动重投。插件重启时，启动恢复将遗留 `sending` 投影为 `sent_unknown`，将尚未领取的 `pending_undo`/`ready` 转为 `expired_unsent` 并提示用户显式重新发送。
4. **有界只读对账**：仅当传输层明确声明具备已发送箱关联查询能力时，`SentReconciler` 才对 `sent_unknown` 作业发起有界只读查询（受超时与频控约束）。只有服务端返回与本次尝试强匹配的保存 ID 或唯一关联标识时，Host 才写入 `mail_sent_evidence` 并将状态转为 `sent`；未查到、超时或不确定时一律保持 `sent_unknown`，绝不推断为“未投递”。

### 3.4 首启策略与本地数据边界

- **默认就绪的受保护收件人策略**：账号首次绑定时，Host 在同一事务中自动创建 `status = 'ready'`、`version = 1`、空名单的受保护策略，用户无需手工初始化即可正常发信。该策略不设自动过期（无 `expires_at`），也不提供整库回滚。若读取失败或记录损坏，Host 绝不将其静默视为空名单，而是直接阻断发信，仅允许用户经 IAM 复核与显式确认后执行 `reset` 重建空策略并记审计。
- **本地存储与零正文审计**：本地持久化以操作系统账户隔离和当前用户专属目录权限为边界；磁盘加密作为部署建议，不作为软件落盘前置条件。V1.0 不自研字段加密，也不宣称具备 SQLCipher 或不可篡改存储。审计表采用闭集字段，绝不记录邮件正文、主题、邮箱地址或文件夹名。

## 4. 唯一交付路线与前置门禁

全方案统一采用 `M0 → M1 → M2` 三段路线，不再并行维护多套阶段编号；详细准出项见[模块 8 §3、§10](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md#3-唯一里程碑与门禁)，并行任务拆解、泳道分工与依赖拓扑见[实施方案（`CORP-DSH-PLAN-050`）](../plans/2026-12-25-xiaoyuan-mail-implementation-plan.md)。

| 里程碑 | 性质 | 核心交付 | 准出与失败处置 |
| --- | --- | --- | --- |
| **M0 宿主认证 go/no-go** | 外部前置依赖（未立项） | 宿主安全组发布版本化 `HostCoremailSessionPort` 契约，明确会话隔离、换号/注销/过期、取消/超时/未知分类，以及文件夹分类与发送关联查询能力 | 受控企业账号通过实测并获批准版本；**未通过时仅允许运行 M1 离线虚拟传输，不打包、不默认启用、不宣称支持真实收发** |
| **M1 离线安全核心** | 本仓可独立实施 | 建立 `@heluo/forge-plugin-mail` 包、SQLite 迁移、`draftDigest`、共享 DLP 适配、`SpamAuthority`、写信与发送协调器、`FakeTransport`、UI 与单元/集成测试 | 通过模块 8 §10 全部 `V1-M1-*` 用例及 `node scripts/check-docs.mjs .`；当前尚未建包，全部待执行 |
| **M2 真实传输与受控验收** | 依赖 M0 + M1 | 实现 `HostCoremailTransport` 适配器，基于 M0 批准接口在受控账号完成同步、阅读、发信、取消与未知对账实测，并履行打包审批 | 通过 `V1-M2-01` 实机验收与发布评审后方可随包启用；未通过前禁止默认启用 |

## 5. 离线原型与验证边界

- **离线交互原型**：[coremail-native-migration-demo.html](../assets/coremail-native-migration-demo.html) 仅用于辅助走查高密度布局与交互体验。原型中可能仍展示后 V1 规划项，凡超出 V1.0 范围的界面元素均不构成 V1.0 范围或 API 承诺。
- **当前验证边界**：当前交付范围为设计文档与静态校验（Markdown 结构、文档编号唯一性、相对链接与锚点、术语与跨文档一致性）。仓库当前尚无 `@heluo/forge-plugin-mail` 实现代码、宿主认证桥或实机联调记录；建包后的测试命令与里程碑准出以模块 8 为准，未实测项保持“待实现/待验”。
