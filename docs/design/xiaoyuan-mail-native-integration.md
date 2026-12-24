# 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案 |
| 版本 | V1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组 |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 门禁 | 逐模块设计索引登记；DSH Design Tokens 门禁（`design-tokens.test.mjs`）；交互原型评审通过；插件单测与端到端联调待验收 |
| 模块状态 | 方案评审与交互原型就绪（待建包实现） |

> 编制依据：基于仓库根 [`.dsh-version`](../../.dsh-version) 锁定的目标 DSH `0.3.0-rc.2` 客户端插件扩展机制、[`小原 Work 产品 UI 设计规范`](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、原 Zy-Mail WebUI（`MailboxListPanel` / `MailList` / `MailSelectionBar` / `MailBatchBar` / `MailDraftsPanel`）源码结构，以及 HeLuoForge 现有企业生态包（`@heluo/forge-core-iam`、`@heluo/forge-plugin-devops-workbench`、`@heluo/forge-plugin-gitee`、`@heluo/forge-plugin-experts`、`@heluo/forge-plugin-xiaoyuan`）。
>
> 交互原型：[小原邮件 DSH 原生集成交互原型](../assets/coremail-native-migration-demo.html)（自包含离线单文件，双击即可在浏览器体验完整桌面壳、高密度邮件列表、审批台、全屏写信、2-Pane 知识工作台与四大原生联动场景）。
>
> 关联文档：[总体架构](../architecture/platform-architecture.md)、[逐模块设计索引](README.md)、[小原 Work 产品 UI 设计规范](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[DOP 工作台详细设计](plugins/forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[Gitee 插件详细设计](plugins/forge-gitee.md)（`CORP-DSH-DESIGN-010`）、[专家智能体插件详细设计](plugins/forge-experts.md)（`CORP-DSH-DESIGN-023`）、[IAM 插件详细设计](plugins/forge-iam.md)（`CORP-DSH-DESIGN-002`）、[策略与审计详细设计](plugins/forge-policy.md)（`CORP-DSH-DESIGN-003`）。

---

## 1. 结论

原 Zy-Mail 以独立桌面客户端形态运行，与「小原 Work」（DSH 宿主）处于割裂窗口状态：用户在阅读邮件、处理研发需求变更、核验缺陷整改证据或进行合规会诊时，需频繁在邮件客户端与小原 Work 之间手动复制粘贴上下文，且独立外壳带来重复的品牌栏、导航栏与高昂的双端维护成本。

本方案将小原邮件改造为 **DSH 原生一级插件模块**（规划包名 `@heluo/forge-plugin-mail`，遵循零修改 DSH 本体原则），在视觉、布局、状态与业务能力四个层面完成原生重构：

1. **宿主原生融合与 UI/UX 升级**：全面映射 `--dsw-*` Design Tokens（支持浅色/深色主题与 macOS/Windows 窗口安全区）；左侧导航栏 `#nav-mail` 使用 DSH 线性单色图标（禁用独立彩色品牌图标）；移除冗余顶部模拟条，采用完整 `100vh` 桌面工作区外壳。
2. **继承并优化原 Zy-Mail 高密度邮件列表**：完整保留原 Zy-Mail `MailboxListPanel` 的空间效率优势（自适应窄列宽 `clamp(276px, 26vw, 328px)`、双行紧凑顶栏 + `会话/逐封` 滑动切换 + 单行 `全部/未读/待处理/P0/P1` 语义筛选条、30px 批量选择工具栏与下拉预设、主题前置 + 左侧 3px 蓝条指示的紧凑邮件行、底部固定批量操作栏与 34px 紧凑分页栏），将核心视口面积释放给右侧阅读与协同区。
3. **Apple 级高频工作台精雕**：构建悬浮 ↔ 全屏专注写信工作台（780px 居中纸面、实时字数统计、AI 帮写、4.5 秒发信撤回与实时 DLP 防泄漏扫描）、精简三层安全审批台（HITL 确认流 + 撤回闭环）以及 Apple Notes/Finder 风格 2-Pane 知识与规则工作台（知识卡片双栏编辑、附件中心、自然语言优先级规则构建器）。
4. **四大原生业务联动闭环**：彻底取代“存量邮件迁移”类低价值孤岛演示，依托小原 Work 统一运行时打通 **DOP 研发协同（需求变更与投产闭环）**、**企业 Gitee（缺陷与整改证据回执）**、**专属专家（专业邮件领域会诊）** 与 **企业 IAM 组织感知 + 内嵌式外发 DLP 防护** 四大高价值原生场景，并支持 `伴随小原` 动态上下文总线与无损交接至主对话。

---

## 2. 目标与非目标

**目标**

- **宿主零侵入集成**：以 DSH Client + Host 插件形态挂载至 `sidebar.panellist` 与 `main.workspace` 插槽，零修改 DSH 核心代码；严格通过 `design-tokens.test.mjs` 静态门禁。
- **高密度列表空间利用率**：参考原 Zy-Mail WebUI 布局标准，在 13 寸桌面分辨率（1280×800 / 1440×900）下首屏可清晰呈现 5 封以上邮件摘要及完整右侧正文、洞察卡片与快捷回复栏，无横向溢出与视觉拥挤。
- **AI 安全发信与可逆操作**：所有 AI 代拟邮件必须经由「审批台」人工显式确认后方可发送；发送支持 4.5 秒延迟撤回（Undo-Send），驳回、归档、标为已处理、稍后提醒及批量操作均具备 5 秒内一键撤销能力。
- **原生生态双向联动**：邮件正文实体（DOP 需求单号、Gitee PR/Commit、专属专家 `@` 提及、发件人 IAM 组织身份）自动识别为可交互原生组件，一键拉起同源插件数据卡片并回填结构化草稿或附件。
- **写信与知识沉淀体验升级**：写信支持悬浮抽屉与全屏专注模式无缝切换（`Esc` 退出）及草稿 Keep-Alive 自动暂存；知识工作台支持从当前邮件一键提炼结构化知识卡片并反哺优先级规则。

**非目标**

- **不自建底层邮件服务器或替代企业 Coremail**：继续通过企业既有邮件协议（IMAP/SMTP/Coremail API）同步与投递，不改变企业邮件归档与合规留痕主体。
- **不将“存量历史邮件全量迁移”作为核心卖点或演示主线**：聚焦增量高频协同、AI 辅助决策与研发/合规业务闭环。
- **不引入重型云端语义 DLP 网关**：V1 内嵌式 DLP 复用确定性规则集（正则 + 域名白名单 + 敏感字段词典，与 `CORP-DSH-DESIGN-020` 策略模型一致），零外传延迟。
- **不在 V1 允许 Agent 静默自动发送邮件**：所有对外发信动作强制遵循 HITL 确认流，不得绕过审批台。

---

## 3. 需求与依赖

| 需求 / 验收条目 | 关系 | 说明 |
|---|---|---|
| 小原 Work 统一工作台整合 | 支撑 | 消除 Zy-Mail 独立桌面壳，统一企业身份、主题 Token 与 AI 伴随体验 |
| `CORP-DSH-DESIGN-036` UI 规范 | 强约束 | 强制使用 `--dsw-*` Design Tokens、DSH 线性图标、浅/深双色模式及 Windows/macOS 窗口安全区 |
| 邮件列表空间利用率重构 | 支撑 | 继承原 Zy-Mail 窄列宽、双行紧凑顶栏、30px 批量选择条与主题前置行高密度布局 |
| 企业研发与合规原生联动 | 支撑 | 贯通 DOP 需求单、Gitee PR/Commit、专属专家会诊、IAM 组织职级与外发 DLP 脱敏 |
| 需求基线安全与审计约束 | 强约束 | 凭据统一交由 Keychain 托管；外发邮件审批与 DLP 脱敏留存本地审计轨迹 |

| 依赖模块 | 类型 | 版本约束 | 缺失时的降级行为 |
|---|---|---|---|
| `@heluo/forge-enterprise-bundle` | 必选 peer | `workspace:*` | 底座未启用时不加载邮件插件 |
| `@heluo/forge-core-iam` | 必选 peer | `workspace:*` | 发件人退化为纯邮箱展示，不渲染组织职级徽章，保留外部域告警 |
| `@heluo/forge-core-credentials-keychain` | 必选 peer | `workspace:*` | 提示前往「设置 → 邮箱凭据」重新授权，禁止明文落盘 |
| `@heluo/forge-plugin-devops-workbench` | 可选联动 | `workspace:*` | 正文 DOP 需求单号退化为纯文本链接，不显示联调影响面弹窗 |
| `@heluo/forge-plugin-gitee` | 可选联动 | `workspace:*` | 正文 PR/Commit 引用退化为普通跳转链接，不显示 CI 证据回执卡片 |
| `@heluo/forge-plugin-experts` | 可选联动 | `workspace:*` | 隐藏「请专家会诊」入口，保留通用「伴随小原」对话 |
| `@heluo/forge-plugin-xiaoyuan` | 可选联动 | `workspace:*` | 「主对话 ↗」退化为复制当前邮件摘要到剪贴板 |

---

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 规划包名 | `@heluo/forge-plugin-mail` |
| 形态 | Host + Client 复合插件（Client 承载工作区 UI 与伴随侧栏，Host 承载本地索引、增量同步与安全发信执行器） |
| 目标 DSH 与 SDK | 仓库根 `.dsh-version` 锁定的 `0.3.0-rc.2`；使用 `slots`、`locale`、`theme` 与 `ctx.inject` |
| 挂载插槽 | `sidebar.panellist`（导航项 `#nav-mail`，DSH 16×16 `currentColor` 线性信封图标 + 未读/待审双角标）、`main.workspace`（六大子视图容器）、`settings.sections`（仅邮件专属设置项，不重复底座通用设置） |
| 不修改的核心 | DSH 宿主外壳、企业底座 `@heluo/forge-enterprise-bundle`、其他业务插件源码 |

### 4.1 信息架构与六大子视图

在 DSH 主工作区顶部采用单行精简页签栏（`今日工作台` / `收件箱 ▾` / `审批台` / `知识与规则`），右侧聚合全局搜索触发器（`⌘K` / `/`）、`写邮件` 主 CTA、`伴随小原` 抽屉开关、同步状态指示器及 `?` 快捷键与帮助浮层：

1. **今日工作台（Today Decision Desk）**：按「待我回复」「待我确认」「重点跟进」聚合当日高优事项，与收件箱实时双向同步。
2. **收件箱与文件夹（Mailbox List + Reading Pane）**：下拉切换 `收件箱`、`重要星标`、`稍后提醒`（支持一键提前召回）、`项目分组`、`发件箱`、`已归档`、`垃圾邮件`。
3. **审批台（AI Send Safety Console）**：精简三层结构（待确认队列 / 邮件正文与收件人风险核验 / 底部固定审批放行条），支持「一键批准并发送（4.5s 可撤回）」「退回修改」「驳回」。
4. **邮件待办（Action Items）**：从邮件自动提取并关联原邮件锚点，支持内联新增、勾选完成与原信跳转。
5. **知识与规则（Knowledge & Priority Workbench）**：Apple Notes/Finder 风格 2-Pane 布局，涵盖「知识卡片」（左栏索引 + 右栏实时编辑与从当前邮件一键沉淀）、「附件中心」（按文件类型着色磁贴 + 预览/引用）、「优先级规则」（自然语言规则构建器 + 实时命中计数 + 原生开关）。
6. **写邮件（Floating ↔ Fullscreen Compose）**：支持右下角悬浮窗与 `⤢ 全屏` 专注模式（780px 居中纸面、`Esc` 退出）、可折叠抄送、AI 帮写菜单、实时字数统计、外部域快速测试与实时 DLP 脱敏。

---

## 5. 交互原型与核心体验架构

### 5.1 邮件列表页空间规划（继承原 Zy-Mail 样式）

针对早期原型中列表列宽偏大、企业内头像与多行元数据挤压视口的问题，本方案直接对齐原 Zy-Mail WebUI（`Zy-Mail/webui/src/components/MailboxListPanel.tsx`、`MailList.tsx`、`MailSelectionBar.tsx`、`MailBatchBar.tsx` 及 `index.css`）的高密度空间架构：

| 区域 | 原 Zy-Mail 参考基准 | 本方案改造落地细节 |
|---|---|---|
| 列表列宽 | `--workspace-mail-list-dsh-width: clamp(260px, 25vw, 328px)` | 采用 `clamp(276px, 26vw, 328px)`，确保 13 寸屏右侧阅读区占比 ≥ 68% |
| 双行紧凑顶栏 | `mailbox-panel__header`（Row 1 标题+计数+模式切换+搜索；Row 2 单行筛选条） | Row 1：`收件箱` + `共 N 封邮件` 胶囊 + `会话 / 逐封` 滑动切换器 + `搜索` 触发按钮；Row 2：单行横滚语义筛选条（`全部` / `● 未读` / `待处理` / `P0` / `P1`） |
| 批量选择条 | `mail-selection-bar`（30px 高度，全选框 + 下拉预设 + 快捷键提示） | 全选框支持半选态（`indeterminate`），`▾` 菜单提供 `全选本页 / 选择未读 / 选择已读 / 选择待处理 / 反选本页 / 清空选择` 及实时计数；右侧提示 `Shift / ⌘ 点击可多选` |
| 紧凑邮件行 | `mail-row`（主题前置 + 左侧 3px 蓝条 + 4 层按需折叠） | Row 1：企业内复选框 + 可点击已读/未读圆点切换 + **主题（未读加粗）** + 右侧 `P0/P1/P2` 高对比徽章；Row 2：发件人 + 右侧时间戳（`tabular-nums`）；Row 3：单行摘要截断；Row 4：仅在存在信号时渲染（`✓ 已处理`、`✦ DOP/Gitee/专家`、`📎 附件`、`○ 待办`），无信号时占 0 高度 |
| 悬浮快捷操作 | 鼠标悬停行右上角浮出 | 不占常规布局空间，提供 `✦ 投喂小原`、`★ 标星`、`✓ 已处理`、`📦 归档` |
| 底部批量栏与分页 | `mail-batch-bar`（仅多选时出现）+ 34px `mailbox-panel__footer` | 选中 ≥1 封时底部固定 2 行批量栏（`✦ 小原总结` + 4 列按钮 `已读 / 未读 / 已处理 / 归档`）；底部 34px 紧凑分页条（`第 1–N / 共 N 封` + 翻页 + 每页条数） |

### 5.2 阅读区与伴随小原上下文总线

- **双层阅读顶栏**：第一层为可点击调整的优先级徽章（`P0/P1/P2`）+ 主题 + 会话数；第二层为精简操作条（`✦ 问小原` / `回复` / `全部回复` / `转发` / `标星` / `归档`），底部固定单行可展开「快速回复」停靠栏（按 `R` 聚焦）。
- **伴随小原动态总线**：点击列表或阅读区任意邮件时，伴随小原自动同步当前邮件上下文；支持「锁定当前邮件」防止切信覆盖，以及一键「主对话 ↗」将完整邮件上下文、关联 DOP/Gitee/专家结论无损交接至小原 Work 主对话流。
- **全键盘效率**：支持 `J`/`K` 上下切换邮件、`R` 快速回复、`S` 标星、`A` 归档、`E` 标记已处理、`C` 写邮件、`/` 或 `⌘K` 全局搜索、`⌘Enter` 提交审批/发送、`Esc` 退出全屏或关闭浮层。

### 5.3 导航与弹窗可靠性规范

- **侧栏图标与折叠态**：`#nav-mail` 严格采用 `16×16` `currentColor` 线性信封 SVG，与「小原对话」「设置」保持视觉权重一致；侧栏折叠按钮采用 macOS 原生风格并对齐 `64px` 折叠态列宽，避免与左上角窗口红绿灯碰撞。
- **全局浮层收口**：所有下拉菜单与帮助浮层统一挂载 `.popover` 类，由 `closePopovers()` 统一收口并监听全局外部点击与 `Esc` 键，杜绝弹窗无法关闭的体验缺陷。

---

## 6. 小原 Work 四大原生业务联动方案

本方案放弃“存量邮件迁移”类低频工具化定位，围绕企业科技与业务团队最高频的四大跨系统痛点，构建邮件与小原 Work 生态插件的原生联动闭环：

| 联动场景 | 对应生态包 | 邮件内触发锚点 | 原生交互与闭环价值 |
|---|---|---|---|
| **1. 需求变更与投产闭环** | `@heluo/forge-plugin-devops-workbench` | 正文识别 `REQ-2026-1842` 渲染 `📋 REQ-2026-1842 · DOP 联动 ↗`；洞察区提供 `DOP 需求联动` 按钮 | 拉起 DOP 需求影响面卡片（需求状态、涉及系统、投产窗口冲突、关联影响评估文档），支持一键将最新 DOP 评估文档作为附件带入回复写信窗 |
| **2. 缺陷与整改证据回执** | `@heluo/forge-plugin-gitee` | 正文识别 PR/Commit 渲染 `⚡ heluo/core-recon#418 · CI 通过 ↗` 与 `🔗 Commit a7f3c92` | 拉起 Gitee 整改证据回执面板（PR 合并状态、CI/压测通过率、Diff 关键变更摘要），一键生成带不可篡改 Commit/流水线证据的正式回执邮件 |
| **3. 专业邮件领域会诊** | `@heluo/forge-plugin-experts` | 正文与洞察区识别合规/法务/安全条款，渲染 `✦ @安全合规专家 ↗` / `✦ @法务审查专家 ↗` | 唤起领域专属专家会诊抽屉，输出结构化风险条款逐条批注与修订建议，一键「采纳会诊意见生成回复草稿」进入审批台 |
| **4. 企业 IAM 组织感知与内嵌式 DLP** | `@heluo/forge-core-iam` + `@heluo/forge-core-policy` | 发件人企业内嵌可点击组织职级胶囊（如 `🛡 信息科技部 · 上级领导`、`⚠ 外部域`）；写信区实时扫描敏感数据 | 查验发件人真实组织架构与汇报关系防止钓鱼冒充；写信添加外部收件人或输入敏感字段（客户号、身份证、密钥、内部拓扑 IP）时实时触发 DLP 告警，支持 `✦ 一键脱敏` 后再提交审批 |

---

## 7. 接口与配置

### 7.1 插件配置 Schema（`settings.sections` 邮件专属页）

本插件仅在设置页声明邮件域配置，不复写底座的企业账号、模型或网关设置：

| 配置项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `mail.sync.intervalSec` | `number` | `60` | 增量同步周期（秒），支持手动即时同步 |
| `mail.list.defaultMode` | `'thread' \| 'single'` | `'single'` | 列表默认展示模式（会话 / 逐封） |
| `mail.send.undoDelayMs` | `number` | `4500` | 发信延迟撤回窗口（毫秒），范围 `0–10000` |
| `mail.send.requireApprovalForAi` | `boolean` | `true` | AI 代拟草稿是否强制经审批台放行（企业策略可锁定为 `true`） |
| `mail.dlp.externalDomainGuard` | `boolean` | `true` | 向非企业白名单域发信时启用实时 DLP 扫描与一键脱敏提示 |
| `mail.linkage.enabledPlugins` | `string[]` | `['devops-workbench','gitee','experts','iam']` | 启用的原生业务联动模块清单 |

### 7.2 宿主与插件内部事件契约（草案）

```text
Client -> Host:
  mail.sync.trigger() -> { syncedCount, unreadCount, syncedAt }
  mail.list.query({ folder, mode, filter, page, limit }) -> { items, total }
  mail.draft.submitApproval({ draftId, dlpCheckResult }) -> { approvalId, status }
  mail.draft.approveAndSend({ approvalId, undoDelayMs }) -> { sendJobId, cancelBefore }
  mail.send.cancel({ sendJobId }) -> { cancelled: boolean }

Client -> Peer Plugins (Optional, fail-soft):
  dop.requirement.inspect({ reqId }) -> { status, window, impactDocs[] }
  gitee.pr.evidence({ repo, prNumber, commitSha }) -> { ciStatus, diffSummary, metrics }
  experts.consult.mail({ expertId, mailId, excerpt }) -> { findings[], suggestedReply }
  iam.identity.resolve({ email }) -> { orgPath, title, relation, isExternal }
```

---

## 8. 权限、凭据与数据安全（IAM + DLP）

| 安全维度 | 处理策略 | 生命周期与失败行为 |
|---|---|---|
| 邮箱凭据 | 统一交由 `@heluo/forge-core-credentials-keychain` SQLite 值级加密存储，禁止在配置文件、前端 `localStorage` 或日志中出现明文口令/Token | 凭据失效或吊销时自动暂停同步，弹出轻量重认证引导，不丢弃本地未发送草稿 |
| 本地索引与草稿 | 邮件本地缓存与 Keep-Alive 草稿存于当前用户隔离的数据目录，受操作系统用户权限保护 | 切换企业账号或退出登录时按底座会话隔离策略清理内存态与敏感缓存 |
| 发信安全护栏（HITL + DLP） | AI 生成草稿默认进入「待确认」审批态；写信与审批阶段执行确定性 DLP 正则扫描（敏感标识、内部地址、外部收件人），命中高危项须人工脱敏或显式二次确认 | DLP 规则集加载失败时按 fail-closed 提醒用户人工核验外部收件人与附件 |
| 审计日志 | 仅记录事件类型、邮件/草稿摘要哈希、审批动作、DLP 命中类别与操作时间，不记录正文与附件明文 | 遵循 `CORP-DSH-DESIGN-003` 本地审计留痕规范 |

---

## 9. 流程与状态机

```mermaid
flowchart TD
  A[增量同步新邮件] --> B[本地规则引擎分级 P0/P1/P2 + IAM 身份核验]
  B --> C[识别正文原生实体: DOP / Gitee / 专属专家]
  C --> D[高密度 Zy-Mail 列表渲染 + 今日工作台聚合]
  D --> E{用户操作}
  E -->|直接阅读/处置| F[快捷回复 / 归档 / 标已处理 / 稍后提醒]
  E -->|点击原生联动锚点| G[拉起 DOP / Gitee / 专家会诊卡片]
  G --> H[一键带入证据附件或会诊意见生成草稿]
  E -->|悬浮/全屏写信| I[实时 DLP 扫描与一键脱敏]
  H --> J[进入审批台 HITL 待确认]
  I --> J
  J -->|批准并发送| K[4.5s 延迟撤回窗口 Undo-Send]
  K -->|4.5s 内点击撤回| I
  K -->|窗口期满| L[执行真实 SMTP/API 投递 + 写入审计记录]
  J -->|驳回/退回修改| M[5s 撤销提示 / 返回编辑态]
```

---

## 10. 失败模式与回退

| 异常场景 | 系统行为 | 用户可见结果 | 恢复 / 回退方式 |
|---|---|---|---|
| 邮件服务端断网或同步超时 | 保留本地缓存列表只读可用，顶部同步状态切换为异常态并指数退避重试 | 同步徽章提示「离线缓存」，不阻塞草稿编辑 | 网络恢复后自动增量同步或点击手动重试 |
| 联动插件（DOP / Gitee / 专家）未安装或离线 | 静默降级为纯文本/普通链接，不影响邮件基础收发与阅读 | 隐藏不可用联动按钮或显示「模块未启用」轻提示 | 安装/启用对应扩展包后自动恢复联动 |
| 写信过程窗口异常刷新 | Keep-Alive 自动暂存草稿至本地存储 | 重开写信窗自动恢复上次未发内容 | 一键恢复或清空草稿 |
| 发信审批后发现收件人/内容有误 | 4.5s 内拦截 Host 投递队列，取消发送并还原为可编辑草稿 | 底部 Toast 倒计时提供「立即撤回」按钮 | 撤回后自动回到写信工作台修改 |
| 插件整体回退 | 从 `deploy/build.json` 的 `desktopExtensions` 移除 `@heluo/forge-plugin-mail` | 下次发版后侧栏隐藏「小原邮件」，不影响宿主与其他插件 | 可回退至独立 Zy-Mail 客户端继续收发 |

---

## 11. 可观测性与测试验收矩阵

### 11.1 关键可观测事件

| 事件名 | 关键字段（不含正文/隐私明文） | 用途 |
|---|---|---|
| `mail.sync.completed` | `durationMs`、`addedCount`、`errorCode?` | 监控增量同步健康度与延迟 |
| `mail.ui.density_render` | `viewportWidth`、`visibleRows`、`listMode` | 验证 13 寸屏高密度列表首屏承载效率 |
| `mail.linkage.triggered` | `targetPlugin`（`dop`/`gitee`/`expert`/`iam`）、`action`、`latencyMs` | 度量四大原生联动场景真实使用率 |
| `mail.dlp.hit` | `ruleCategory`、`isExternalRecipient`、`maskedByUser` | 监控外发防泄漏拦截与一键脱敏采纳率 |
| `mail.send.lifecycle` | `source`（`human`/`ai_approved`）、`undone`、`result` | 核验 HITL 审批闭环与误发撤回率 |

### 11.2 测试验收矩阵

| 层级 | 覆盖重点 | 验收标准 |
|---|---|---|
| 视觉与 Token 门禁 | `design-tokens.test.mjs` 扫描全量 CSS/组件；浅色/深色双主题对比度；macOS/Windows 窗口安全区 | 0 硬编码品牌色违规；`#nav-mail` 使用 DSH 线性图标；所有浮层点击外部与 `Esc` 100% 关闭 |
| 空间布局与响应式 | 1280×800、1440×900、1920×1080 视口下邮件列表、审批台、2-Pane 知识台与全屏写信 | 1280×800 首屏展示 ≥5 封邮件且无横向滚动条；列表列宽严格锁定在 `276px–328px` |
| 状态与可逆性单测 | 4.5s Undo-Send、5s 归档/驳回/批量撤销、多选 `Shift/⌘` 与预设菜单、`稍后提醒` 召回 | 撤销后列表、角标、未读计数与详情区 100% 一致 |
| 原生联动集成测试 | DOP 需求单带附件回复、Gitee PR 证据回执、专家会诊采纳草稿、IAM 外部域 + DLP 一键脱敏 | 联动插件在线时全链路跑通；联动插件缺失时优雅降级零报错 |

---

## 12. 打包、升级与未决事项

### 12.1 交付与分阶段实施建议

- **Phase 1（UI 壳层与核心收发）**：落地 `@heluo/forge-plugin-mail` 插件骨架、Zy-Mail 高密度列表页、阅读区、全屏写信与审批台，完成 `design-tokens.test.mjs` 门禁与 Coremail 凭据 Keychain 托管。
- **Phase 2（四大原生联动闭环）**：依次接入 IAM 组织身份 + DLP 脱敏、DOP 需求单联动、Gitee 整改证据回执与专属专家会诊，并打通伴随小原向主对话的无损交接。
- **Phase 3（知识沉淀与平滑替换）**：上线 2-Pane 知识卡片与自然语言优先级规则，完成内网试点验证后逐步收敛独立 Zy-Mail 客户端分发通道。

### 12.2 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| Coremail 企业版 API 与现有 IMAP/SMTP 双通道在企业内网的最终鉴权与增量拉取配额 | 邮箱运维组 / 平台组 | Phase 1 同步引擎选型与轮询频率上限 |
| AI 代拟邮件经审批台人工确认后，是否需在邮件头写入自定义 `X-Xiaoyuan-Approval-Id` 审计标记 | 安全合规部 / 平台组 | 审计对账与合规留痕字段定义 |
| `@heluo/forge-plugin-mail` 是随通用员工包默认内置还是通过企业插件市场按需启用 | 产品负责人 / 平台组 | `deploy/build.json` 打包清单与安装包体积预算 |
