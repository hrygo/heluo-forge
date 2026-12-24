# 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成与体验改造方案 |
| 版本 | V1.1 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 门禁 | 逐模块设计索引登记；离线原型交互评审；插件实现阶段的 Token、插槽契约单测与端到端联调待验收 |
| 模块状态 | 方案评审与离线交互原型（原型不是插件实现；待建包实现） |

> 编制依据：基于仓库根 [`.dsh-version`](../../.dsh-version) 锁定的目标 DSH `0.3.0-rc.2` 客户端插件扩展机制、[`小原 Work 产品 UI 设计规范`](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、原 Zy-Mail WebUI（`MailboxListPanel` / `MailList` / `MailSelectionBar` / `MailBatchBar` / `MailDraftsPanel`）源码结构，以及 HeLuoForge 现有企业生态包（`@heluo/forge-core-iam`、`@heluo/forge-plugin-devops-workbench`、`@heluo/forge-plugin-gitee`、`@heluo/forge-plugin-experts`、`@heluo/forge-plugin-xiaoyuan`）。
>
> 交互原型：[小原邮件 DSH 原生集成交互原型](../assets/coremail-native-migration-demo.html)（自包含离线单文件，仅用于设计阶段的交互走查；其中的宿主外壳、账号菜单、主对话页、目录与敏感信息提示均为演示态，不是插件制品或可交付实现，也不作为门禁通过证据）。
>
> 关联文档：[总体架构](../architecture/platform-architecture.md)、[逐模块设计索引](README.md)、[小原 Work 产品 UI 设计规范](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[Coremail「一壳两用」与双形态端到端闭环架构总方案](coremail-dual-mode-architecture.md)（`CORP-DSH-DESIGN-032`）及其[聊天框交接子方案](coremail-dual-mode/08-agent-handoff-and-chat-bridge.md)、[DOP 工作台详细设计](plugins/forge-devops-workbench.md)（`CORP-DSH-DESIGN-028`）、[Gitee 插件详细设计](plugins/forge-gitee.md)（`CORP-DSH-DESIGN-010`）、[专家智能体插件详细设计](plugins/forge-experts.md)（`CORP-DSH-DESIGN-023`）、[IAM 插件详细设计](plugins/forge-iam.md)（`CORP-DSH-DESIGN-002`）、[策略与审计详细设计](plugins/forge-policy.md)（`CORP-DSH-DESIGN-003`）。
>
> 方案关系：本方案规划独立的 `@heluo/forge-plugin-mail` 原生面板形态，不替代或废止 `CORP-DSH-DESIGN-032` 的双态交付基线。两者实施前须先冻结演替关系；同一用户不得同时暴露两个邮件入口（不得重复注册同一 `sidebar.panellist`/`main` key），旧入口下线条件写入实施计划。

### 分模块独立落地详设索引

为便于研发并行建包、逐阶段评审与验收，本主方案已按功能与架构边界拆分为 6 份独立受控子设计文档（位于 [`docs/design/xiaoyuan-mail-native-integration/`](xiaoyuan-mail-native-integration/)）：

| 编号 | 模块 | 对应阶段 | 详设文档 |
| --- | --- | --- | --- |
| `CORP-DSH-DESIGN-040A` | 模块 1：DSH 宿主外壳融合、Design Tokens 与导航规范 | Phase 1 | [01-dsh-shell-tokens-and-navigation.md](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md) |
| `CORP-DSH-DESIGN-040B` | 模块 2：原 Zy-Mail 高密度邮件列表、阅读区与伴随小原总线 | Phase 1 | [02-high-density-mailbox-and-reading-pane.md](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md) |
| `CORP-DSH-DESIGN-040C` | 模块 3：悬浮/全屏专注写信与三层安全审批台（HITL） | Phase 1 | [03-compose-and-approval-safety-console.md](xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md) |
| `CORP-DSH-DESIGN-040D` | 模块 4：今日决策台、邮件待办与 2-Pane 知识规则工作台 | Phase 3 | [04-knowledge-workbench-and-priority-rules.md](xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md) |
| `CORP-DSH-DESIGN-040E` | 模块 5：四大企业原生业务联动与优雅降级 | Phase 2 | [05-native-ecosystem-linkages.md](xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md) |
| `CORP-DSH-DESIGN-040F` | 模块 6：安全防护、内嵌式 DLP、同步引擎与验收矩阵 | Phase 1–3 | [06-security-dlp-sync-and-verification.md](xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md) |

---

## 1. 结论

原 Zy-Mail 以独立桌面客户端形态运行，与「小原 Work」（DSH 宿主）处于割裂窗口状态：用户在阅读邮件、处理研发需求变更、核验缺陷整改证据或进行合规会诊时，需频繁在邮件客户端与小原 Work 之间手动复制粘贴上下文，且独立外壳带来重复的品牌栏、导航栏与高昂的双端维护成本。

本方案将小原邮件改造为 **DSH 原生一级插件模块**（规划包名 `@heluo/forge-plugin-mail`，遵循零修改 DSH 本体原则），在视觉、布局、状态与业务能力四个层面完成原生重构：

1. **宿主原生融合与 UI/UX 升级**：全面映射 `--dsw-*` Design Tokens（支持浅色/深色主题与 macOS/Windows 窗口安全区）；左侧导航栏 `#nav-mail` 使用 DSH 线性单色图标（禁用独立彩色品牌图标）；移除冗余顶部模拟条，采用完整 `100vh` 桌面工作区外壳。
2. **继承并优化原 Zy-Mail 高密度邮件列表**：完整保留原 Zy-Mail `MailboxListPanel` 的空间效率优势（自适应窄列宽 `clamp(276px, 26vw, 328px)`、双行紧凑顶栏 + `会话/逐封` 滑动切换 + 单行 `全部/未读/待处理/P0/P1` 语义筛选条、30px 批量选择工具栏与下拉预设、主题前置 + 左侧 3px 蓝条指示的紧凑邮件行、底部固定批量操作栏与 34px 紧凑分页栏），将核心视口面积释放给右侧阅读与协同区。
3. **Apple 级高频工作台精雕**：构建悬浮 ↔ 全屏专注写信工作台（780px 居中纸面、实时字数统计、AI 帮写、4.5 秒发信撤回与插件本地发前敏感信息提示）、精简三层安全审批台（HITL 确认流 + 撤回闭环）以及 Apple Notes/Finder 风格 2-Pane 知识与规则工作台（知识卡片双栏编辑、附件中心、自然语言优先级规则构建器）。
4. **原生业务联动与安全交接**：以 DSH 既有扩展点为边界提供 **DOP 需求影响面（可选 Host 只读服务）**、**Gitee 缺陷与整改证据（可选 Host 只读服务）**、**专业领域专家会诊（主对话草稿交接，由专家插件原生入口完成选择与派发）**，以及 **当前员工 IAM 会话门禁 + 本地发前敏感信息提示**。邮件内 `伴随小原` 是本地上下文面板，其 `主对话 ↗` 通过 `conversation.input` 只写主对话草稿、不自动发送，替代伪造的跨插件事件总线或自建聊天页。

---

## 2. 目标与非目标

**目标**

- **宿主零侵入集成**：以 DSH Host + Client 复合插件形态注册 `sidebar.panellist`（`id: forge-mail`）、同 id 的 `main` 面板、`settings.section`（及可选的 `settings.section.icon`），零修改 DSH 核心代码；Client 只经 `ctx.slots.inject`/`ctx.slots.register`、`ctx.locale` 与 DSH 公开客户端服务交互，不使用 iframe 页面或自建应用根。
- **高密度列表空间利用率**：参考原 Zy-Mail WebUI 布局标准，在 13 寸桌面分辨率（1280×800 / 1440×900）下首屏可清晰呈现 5 封以上邮件摘要及完整右侧正文、洞察卡片与快捷回复栏，无横向溢出与视觉拥挤。
- **AI 安全发信与可逆操作**：所有 AI 代拟邮件必须经由「审批台」人工显式确认后方可发送；发送支持 4.5 秒延迟撤回（Undo-Send），驳回、归档、标为已处理、稍后提醒及批量操作均具备 5 秒内一键撤销能力。
- **原生生态只读联动与草稿回填**：邮件正文实体（DOP 需求单号、Gitee PR/Commit、专家会诊入口）识别为可交互组件；DOP/Gitee 证据经 Host 服务只读获取，专家会诊与主对话交接只写入 DSH 主对话草稿，不自动发送。当前员工身份只读取 IAM 会话，不推断发件人组织身份。
- **写信与知识沉淀体验升级**：写信支持悬浮抽屉与全屏专注模式无缝切换（`Esc` 退出）及草稿 Keep-Alive 自动暂存；知识工作台支持从当前邮件一键提炼结构化知识卡片并反哺优先级规则。

**非目标**

- **不自建底层邮件服务器或替代企业 Coremail**：继续通过企业既有邮件协议（IMAP/SMTP/Coremail API）同步与投递，不改变企业邮件归档与合规留痕主体。
- **不将“存量历史邮件全量迁移”作为核心卖点或演示主线**：聚焦增量高频协同、AI 辅助决策与研发/合规业务闭环。
- **不自建企业级 DLP 或数据分类分级**：`CORP-DSH-DESIGN-020` 策略模型明确不做语义分析、数据分类分级或 DLP 能力。企业邮件 DLP 仍由企业邮件系统/网关负责；插件只提供本地的、规则数量有上限的「发前敏感信息提示」（不称 DLP、不宣称覆盖率、不替代企业 DLP 或授权），提示规则不命中不代表内容合规。
- **不新增发件人组织目录能力**：`forge-core-iam` 只提供当前登录员工的身份视图与会话状态，不提供按邮箱查询任意发件人组织架构或汇报关系的接口。原型里的收件人组织/汇报关系标签仅为演示数据，不作为 V1 能力。
- **不在 V1 允许 Agent 静默自动发送邮件**：所有对外发信动作强制遵循 HITL 确认流，不得绕过审批台。

---

## 3. 需求与依赖

| 需求 / 验收条目 | 关系 | 说明 |
|---|---|---|
| 小原 Work 统一工作台整合 | 支撑 | 消除 Zy-Mail 独立桌面壳，统一企业身份、主题 Token 与 AI 伴随体验 |
| `CORP-DSH-DESIGN-036` UI 规范 | 强约束 | 强制使用 `--dsw-*` Design Tokens、DSH 线性图标、浅/深双色模式及 Windows/macOS 窗口安全区 |
| 邮件列表空间利用率重构 | 支撑 | 继承原 Zy-Mail 窄列宽、双行紧凑顶栏、30px 批量选择条与主题前置行高密度布局 |
| 企业研发与合规原生联动 | 支撑 | 贯通 DOP 只读需求面、Gitee 只读证据、专家会诊主对话交接、当前员工 IAM 会话与本地发前敏感提示 |
| 需求基线安全与审计约束 | 强约束 | 凭据统一经底座 `credentials`/Keychain 托管；外发邮件审批与本地提示操作留存本地审计轨迹 |

| 依赖 / 能力 | 接入方式 | 缺失时的降级行为 |
|---|---|---|
| `@heluo/forge-enterprise-bundle` | 包清单唯一底座 peer：`peerDependencies["@heluo/forge-enterprise-bundle"] = "workspace:*"`；`cordis.patch.yml` 用 `cordis:group` 门控 `inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }` | 底座未启用或未就绪时不加载邮件插件 |
| `iam` Host 服务（底座内件） | 运行期 `ctx.get('iam')` / `ctx.inject(['iam'])`；不声明对 `@heluo/forge-core-iam` 的独立包依赖 | 当前员工身份不可验证时拒绝邮箱读写/发送/交接，显示「企业身份未就绪」，不得退化为匿名或本地登录态 |
| `credentials` Host 服务（底座内件） | 运行期读取（钥匙串 SQLite 值级加密）；不声明对 `@heluo/forge-core-credentials-keychain` 的独立包依赖 | 阻止同步与发送，引导到邮件设置页重新授权，禁止明文落盘或临时降级为内存口令 |
| `devopsWorkbench` Host 服务 | 可选；运行期 `ctx.get('devopsWorkbench')`，只读 `getRequirements` / `readRequirementDetail` / `listRequirementAttachments` 等 | DOP 联动降级为不显示入口，正文需求单号保持纯文本，不伪造数据、不请求写接口 |
| `gitee` Host 服务 | 可选；运行期 `ctx.get('gitee')`，只读 `read({ action: 'gitee.pr.read' / 'gitee.repository.read', target, params })` 返回信封 | Gitee 联动降级为普通引用文本；`failed` / `unknown` / 缺字段时不显示证据卡，不臆造 CI 或指标 |
| `forgeExperts` Host 服务 / 专家插件 | 可选；邮件插件不直接创建专家任务或派发，只把上下文写入 DSH 主对话草稿，由专家插件原生 `@专家` 入口和其门禁完成 | 隐藏「请专家会诊」快捷入口，保留普通主对话草稿交接 |
| DSH Client 服务 `conversation` / `sessions` / `layout` | Client 运行期 `ctx.inject(['layout','conversation','sessions'], ...)`；非 npm peer | 主对话草稿通道不可用时回退剪贴板/手动复制摘要，不丢上下文、不自动发送 |
| `@heluo/forge-plugin-xiaoyuan` | **不是**本方案依赖；主对话是 DSH 宿主内建能力，不由小原通道插件提供 | — |

说明：包清单仅声明 `@heluo/forge-enterprise-bundle` 与可选的 `react`（`peerDependenciesMeta.react.optional = true`）；其余为运行期能力探测，不写进 `peerDependencies`、不跨包相对路径导入，也不复制内件服务。

---

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 规划包名 | `@heluo/forge-plugin-mail` |
| 形态 | Host + Client 复合插件（Client 承载工作区 UI 与邮件内本地伴随面板；Host 承载本地索引、增量同步、只读联动适配与受控发信执行器） |
| 目标 DSH 与 SDK | 以仓库根 `.dsh-version` 为唯一真源；Client 使用 `slots`、`locale`、`layout` 服务与 `ctx.inject`；Host 使用 Cordis 插件 `apply`、`ctx.provide`/`ctx.inject`、`ctx.effect` |
| 挂载插槽 | `sidebar.panellist`（`id: forge-mail`，16×16 `currentColor` 线性信封图标；`sidebar.panellist.trailing` 在宿主声明时注册未读/待审计数）、`main`（keyed，key/panelId 与侧栏 id 同为 `forge-mail`）、`settings.section`（`id: forge-mail`，仅邮件专属设置项）与可选 `settings.section.icon`（同 id） |
| 不修改的核心 | DSH 宿主外壳、企业底座 `@heluo/forge-enterprise-bundle`、其他业务插件源码；不注入宿主 DOM、不读取其他插件 DOM/样式/源码、不替换应用根或自建对话页 |

### 4.1 包结构与装配约束

- **Host / Client 双侧产物**：单包 `@heluo/forge-plugin-mail`，`package.json` 声明 `private: true`、`engines.dsh: ">=0.3.0-rc.2"`、真实 `scripts.test = "node --test"`、`exports` 含 `.` / `./client` / `./package.json` / `./icon` / `./locale/*.json`、`dsh.bundle.patch: "./cordis.patch.yml"`，以及 `dsh.client: { platform: "web", immediately: true, inject: ["slots", "locale"] }`。Host 入口 `src/index.mjs` 导出 `apply(ctx, config)` 并 `ctx.provide('forgeMail', service)`；Client 入口 `client.js` 为宿主 module loader 可加载的单文件 React 组件，使用宿主提供的 React 基线，不导入其他 Harness Client 包。
- **补丁层与登记**：`cordis.patch.yml` 以 `cordis:group` 门控底座并写入显式 `config`；落包时按 `add-forge-plugin` 流程同步登记 `services/forge-desktop/enterprise-config.mjs` 的扩展表与 `deploy/build.json` 的 `build.desktopExtensions`（含角色与 zone），否则不能声称可随员工包交付。`settings.section.icon` 与 `sidebar.panellist.trailing` 属于可选宿主槽位：通过 `ctx.slots.inject(...)` 等待声明，缺失时只降级相应图标/计数，不探测其他插件或写入宿主 DOM。
- **Host 路由与清理**：邮件业务只经插件自有 `/api/forge-mail/*` Host 路由（`webServer.register`，`connection.admit` 准入）提供；同步、索引、发信和只读联动适配都在 Host 侧，并通过 `ctx.effect(() => () => cleanup())` 释放注册、定时器/轮询与在途请求。Client 不持有邮箱凭据，不直接访问 Coremail/IMAP/SMTP，也不直接调用其他插件的 Client 模块。
- **配置与本地存储**：插件设置由 Host `Config`/Schema 驱动，只暴露邮件域配置，见 §7.1；本地邮件索引与未发送草稿属于插件自有数据，放当前用户隔离目录（或宿主提供的 `storageDomain` 服务），退出登录只清理内存态与可重建缓存，不丢弃用户未发送草稿。IMAP/SMTP 与 Coremail 协议细节按实施阶段单独核验，本文不宣称已完成企业联调。
- **UI 约束**：Client 沿用宿主主题变量 `--dsw-alias-*` 与浅/深色主题，不硬编码颜色或静态色 Token，不注入独立字体/整页样式，不以 iframe 页面承载邮件 UI；功能图标统一使用线性 SVG、`stroke=currentColor`，不以 emoji、实心字符或品牌彩色图标作为功能图标（原型中的文字符号仅作离线交互示意）。实现阶段以覆盖 `packages/forge-plugin-mail` 的 Token/静态检查与插槽单测为门禁。当前仓库已有 `tests/engineering-design-tokens.test.mjs` 仅覆盖既有工程套件包；本设计不声称 `design-tokens.test.mjs` 已存在或已通过。

### 4.2 DSH 扩展点与原生交互契约

| 目标 | DSH 扩展点 / 服务 | 契约 | 禁止或替代方案 |
|---|---|---|---|
| 左侧一级入口 | `sidebar.panellist` list 槽位 | `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'forge-mail', order: 30, label: ... }, SidebarMailIcon))`；图标为 `16×16` 线性描边、`currentColor` | 不把插件注册成整个宿主侧栏；不自建品牌区、对话列表或设置齿轮 |
| 未读 / 待审计数 | `sidebar.panellist.trailing` list 槽位（可选） | 宿主声明该槽位时以同一 `id: forge-mail` 注册只读计数；宿主未声明时在邮件 `main` 面板内展示计数，不写宿主行 DOM | 不把角标塞进宿主其他侧栏项 |
| 邮件工作区 | `main` keyed 槽位 | `ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'forge-mail', panelId: 'forge-mail' }, MailWorkspace))`；由宿主 `ctx.inject(['layout'])` 调用 `layout.selectPanel('forge-mail')` 进入，`layout.selectPanel(null)` 返回对话 | 不存在 `main.workspace`；`shell.overlay` 只用于跨面板浮层/确认/Toast，不承载持久工作区；不替换宿主外壳 |
| 邮件设置页 | `settings.section` list 槽位 + `settings.section.icon` keyed 槽位（可选） | 仅注册 `id: 'forge-mail'` 邮件配置分区；可选图标同 id 经 `ctx.slots.inject('settings.section.icon', ...)` 门控 | 不重复底座 IAM/模型/网关设置，不发明 `settings.sections` |
| 邮件内 `伴随小原` | 邮件主面板内的本地 React 状态 | 上下文绑定（当前邮件、锁定、多选拖入）只属于邮件 Client model；可做确定性本地快捷动作，或组装上下文消息准备交接；不注册独立 DSH 槽位 | 不存在 `copilot.dock` 槽位；不自建第二 AI 会话或第二套模型通道 |
| 主对话交接 | DSH Client 服务 `conversation` / `sessions` / `layout` | 组装带邮件主题与上下文的纯文本草稿，经 `conversation.input.for(binding.ctx)`（或 `conversation.input.setDraft` 兼容路径）写入当前会话输入框，再 `layout.selectPanel(null)` 切回主对话；不调用 `submit`/`send`/回车。写入前只读探测现有草稿，覆盖/追加/取消经 `shell.overlay` 确认；未知草稿禁止静默覆盖；插件不可用或服务缺失时回退剪贴板/手动复制 | 不创建新会话、不修改云端专家绑定态、不把原型中的聊天消息直接写入宿主数据；不假设存在 `copilot.dock` 或自建聊天页 |
| 专家会诊 | 主对话草稿交接 + `forgeExperts` 原生入口 | 用户点击「请专家会诊」只生成带问题与邮件摘录的草稿，专家选择、`@` 提及、选择绑定与派发由专家插件在其原生 UI/门禁内完成 | 不调用虚构的 `experts.consult.mail`；不绕过专家插件的 IAM/范围/策略门禁，不从邮件插件直接创建专家任务 |
| 可选寄生在聊天输入框的动作 | `conversation.input.right` list 槽位（按需，可选） | 若未来需要在对话输入框右侧放「引用邮件」小动作，只注册一个紧凑按钮；`conversation.input.right` 不是整块聊天输入区/状态通道 | 不在该槽位渲染整块输入框或复制宿主对话界面 |
| 全局提示与浮层 | `shell.overlay` list 槽位（按需，可选） | 仅用于跨面板的确认弹窗、草稿冲突提示与短暂 Toast，纯文本/React 文本节点渲染 | 不把邮件工作区、对话页或设置页挂到 `shell.overlay` |

主对话交接细则沿用 [CORP-DSH-DESIGN-032 子方案 08](coremail-dual-mode/08-agent-handoff-and-chat-bridge.md)：单在途锁、切屏与挂载重试、草稿冲突三选一、未知草稿禁止追加、IAM 撤权清理、失败复制兜底。任何邮件动作不自动发送邮件，也不自动提交主对话消息。

### 4.3 信息架构与六大子视图

在 DSH 主工作区顶部采用单行精简页签栏（`今日工作台` / `收件箱 ▾` / `审批台` / `知识与规则`），右侧聚合全局搜索触发器（`⌘K` / `/`）、`写邮件` 主 CTA、`伴随小原` 抽屉开关、同步状态指示器及 `?` 快捷键与帮助浮层：

1. **今日工作台（Today Decision Desk）**：按「待我回复」「待我确认」「重点跟进」聚合当日高优事项，与收件箱实时双向同步。
2. **收件箱与文件夹（Mailbox List + Reading Pane）**：下拉切换 `收件箱`、`重要星标`、`稍后提醒`（支持一键提前召回）、`项目分组`、`发件箱`、`已归档`、`垃圾邮件`。
3. **审批台（AI Send Safety Console）**：精简三层结构（待确认队列 / 邮件正文与收件人风险核验 / 底部固定审批放行条），支持「一键批准并发送（4.5s 可撤回）」「退回修改」「驳回」。
4. **邮件待办（Action Items）**：从邮件自动提取并关联原邮件锚点，支持内联新增、勾选完成与原信跳转。
5. **知识与规则（Knowledge & Priority Workbench）**：Apple Notes/Finder 风格 2-Pane 布局，涵盖「知识卡片」（左栏索引 + 右栏实时编辑与从当前邮件一键沉淀）、「附件中心」（按文件类型着色磁贴 + 预览/引用）、「优先级规则」（自然语言规则构建器 + 实时命中计数 + 原生开关）。
6. **写邮件（Floating ↔ Fullscreen Compose）**：支持右下角悬浮窗与 `⤢ 全屏` 专注模式（780px 居中纸面、`Esc` 退出）、可折叠抄送、AI 帮写菜单、实时字数统计、外部域快速测试与本地发前敏感信息提示。

---

## 5. 交互原型与核心体验架构

### 5.1 邮件列表页空间规划（继承原 Zy-Mail 样式）

针对早期原型中列表列宽偏大、企业内头像与多行元数据挤压视口的问题，本方案直接对齐原 Zy-Mail WebUI（`Zy-Mail/webui/src/components/MailboxListPanel.tsx`、`MailList.tsx`、`MailSelectionBar.tsx`、`MailBatchBar.tsx` 及 `index.css`）的高密度空间架构：

| 区域 | 原 Zy-Mail 参考基准 | 本方案改造落地细节 |
|---|---|---|
| 列表列宽 | `--workspace-mail-list-dsh-width: clamp(260px, 25vw, 328px)` | 采用 `clamp(276px, 26vw, 328px)`，确保 13 寸屏右侧阅读区占比 ≥ 68% |
| 双行紧凑顶栏 | `mailbox-panel__header`（Row 1 标题+计数+模式切换+搜索；Row 2 单行筛选条） | Row 1：`收件箱` + `共 N 封邮件` 胶囊 + `会话 / 逐封` 滑动切换器 + `搜索` 触发按钮；Row 2：单行横滚语义筛选条（`全部` / `● 未读` / `待处理` / `P0` / `P1`） |
| 批量选择条 | `mail-selection-bar`（30px 高度，全选框 + 下拉预设 + 快捷键提示） | 全选框支持半选态（`indeterminate`），`▾` 菜单提供 `全选本页 / 选择未读 / 选择已读 / 选择待处理 / 反选本页 / 清空选择` 及实时计数；右侧提示 `Shift / ⌘ 点击可多选` |
| 紧凑邮件行 | `mail-row`（主题前置 + 左侧 3px 蓝条 + 4 层按需折叠） | Row 1：企业内复选框 + 可点击已读/未读圆点切换 + **主题（未读加粗）** + 右侧 `P0/P1/P2` 高对比徽章；Row 2：发件人 + 右侧时间戳（`tabular-nums`）；Row 3：单行摘要截断；Row 4：仅在存在信号时渲染（`已处理`、`DOP/Gitee/专家`、`附件`、`○ 待办`），无信号时占 0 高度 |
| 悬浮快捷操作 | 鼠标悬停行右上角浮出 | 不占常规布局空间，提供 `投喂小原`、`标星`、`已处理`、`归档` |
| 底部批量栏与分页 | `mail-batch-bar`（仅多选时出现）+ 34px `mailbox-panel__footer` | 选中 ≥1 封时底部固定 2 行批量栏（`小原总结` + 4 列按钮 `已读 / 未读 / 已处理 / 归档`）；底部 34px 紧凑分页条（`第 1–N / 共 N 封` + 翻页 + 每页条数） |

### 5.2 阅读区与伴随小原上下文总线

- **双层阅读顶栏**：第一层为可点击调整的优先级徽章（`P0/P1/P2`）+ 主题 + 会话数；第二层为精简操作条（`问小原` / `回复` / `全部回复` / `转发` / `标星` / `归档`），底部固定单行可展开「快速回复」停靠栏（按 `R` 聚焦）。
- **伴随小原上下文面板**：点击列表或阅读区任意邮件时，邮件 Client 状态自动同步当前上下文；支持「锁定当前邮件」防止切信覆盖。一键「主对话 ↗」将邮件摘要、已获取的只读关联事实与需要继续处理的问题组装为纯文本草稿，按 §4.2 的 `conversation.input` 草稿交接路径写入当前 DSH 主对话输入框并切回对话，用户审阅后自行发送；不自动提交，不调用不存在的跨插件事件总线或聊天 API。服务不可用时回退剪贴板/手动复制摘要。
- **全键盘效率**：支持 `J`/`K` 上下切换邮件、`R` 快速回复、`S` 标星、`A` 归档、`E` 标记已处理、`C` 写邮件、`/` 或 `⌘K` 全局搜索、`⌘Enter` 提交审批/发送、`Esc` 退出全屏或关闭浮层。

### 5.3 导航与弹窗可靠性规范

- **侧栏图标与折叠态**：插件只向 `sidebar.panellist` 注册 `id: forge-mail` 的入口，图标采用 `16×16` `currentColor` 线性信封 SVG；宿主导航行与折叠按钮归 DSH 所有，原型中的 `#nav-mail` 与折叠交互仅为外壳模拟，不作为实现契约。实现时遵循宿主既有侧栏折叠布局与 macOS/Windows 窗口安全区 Token。
- **全局浮层收口**：所有下拉菜单与帮助浮层统一挂载 `.popover` 类，由 `closePopovers()` 统一收口并监听全局外部点击与 `Esc` 键，杜绝弹窗无法关闭的体验缺陷。

---

## 6. 小原 Work 四大原生业务联动方案

本方案放弃“存量邮件迁移”类低频工具化定位，围绕企业科技与业务团队最高频的四大跨系统痛点，构建邮件与小原 Work 生态插件的原生联动闭环：

| 联动场景 | 对应生态包 | 邮件内触发锚点 | 原生交互与闭环价值 |
|---|---|---|---|
| **1. 需求变更与投产闭环** | 可选 Host 服务 `devopsWorkbench`（由 `@heluo/forge-plugin-devops-workbench` 提供） | 正文识别需求单号后显示「DOP 需求联动」入口（仅在服务可用时） | Host 适配器只读调用 `getRequirements` / `readRequirementDetail` / `listRequirementAttachments` 获取需求状态与文档事实，以卡片展示并可将可读附件带入回复草稿；服务缺失或读取失败时保持纯文本，不调用写回/派发接口 |
| **2. 缺陷与整改证据回执** | 可选 Host 服务 `gitee`（由 `@heluo/forge-plugin-gitee` 提供） | 正文识别 PR/Commit 引用后按能力显示「查看 Gitee 事实」入口 | Host 只读调用 `gitee.read({ action: 'gitee.pr.read' / 'gitee.repository.read', target, params })`，仅当读信封 `status` 为 `succeeded`/`partial` 且字段确有证据时展示；缺失字段标为不可得，`failed`/`unknown` 不生成证据回执。只读、受 Gitee 策略守卫准入，不回写 Gitee |
| **3. 专业邮件领域会诊** | 可选 `forgeExperts` 原生入口 / 主对话草稿交接 | 正文与洞察区识别合规/法务/安全条款后显示「交给专家会诊」快捷入口 | 将主题、必要摘录与待会诊问题写入 DSH 主对话草稿，由用户在 DSH 中选择专家并由专家插件原生 mentions/selection/dispatch 与策略门禁执行；邮件插件不直调专家派发、不伪造专家回复或风险批注，专家插件缺失时隐藏该入口 |
| **4. 当前员工 IAM 会话与发前敏感信息提示** | Host `iam` / `credentials` 服务 + 插件本地确定性规则 | 仅展示当前登录员工的 IAM 身份与会话状态；收件人含非企业域时显示本地外部域提示；写信/审批时运行插件本地敏感信息提示 | 所有邮箱读写/同步/发送前核验 IAM 会话与凭据有效，失效时拒绝并引导重新认证；本地敏感信息规则只做行级确定性提示与一键脱敏建议，不称 DLP、不做分类分级、不宣称覆盖率、不替代企业 DLP；原型中的发件人组织/汇报关系标签属于模拟数据，非 IAM 能力 |

---

## 7. 接口与配置

### 7.1 插件配置 Schema（`settings.section`，`id: forge-mail`）

本插件仅在设置页声明邮件域配置，不复写底座的企业账号、模型或网关设置：

| 配置项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `mail.sync.intervalSec` | `number` | `60` | 增量同步周期（秒），支持手动即时同步 |
| `mail.list.defaultMode` | `'thread' \| 'single'` | `'single'` | 列表默认展示模式（会话 / 逐封） |
| `mail.send.undoDelayMs` | `number` | `4500` | 发信延迟撤回窗口（毫秒），范围 `0–10000` |
| `mail.send.requireApprovalForAi` | `boolean` | `true` | AI 代拟草稿是否强制经审批台放行（企业策略可锁定为 `true`） |
| `mail.safety.externalDomainWarn` | `boolean` | `true` | 收件人含非企业域时展示本地提醒并纳入人工确认；不是 DLP |
| `mail.safety.localSensitiveHint` | `boolean` | `true` | 启用插件本地的发前敏感信息提示（规则数量有上限，仅提示与脱敏建议） |

配置由插件 Host `Config`/设置页读写；是否启用可选联动由宿主服务是否可用自动决定，不提供「启用某其他插件」的插件配置键，也不读取其他插件私有配置。

### 7.2 宿主侧业务接口与跨插件能力契约（设计约定）

```text
Client -> 本插件 Host（仅 /api/forge-mail/*，经 connection 准入；方法名与载荷为设计约定，当前未实现）:
  GET  /api/forge-mail/status
  POST /api/forge-mail/sync
  GET  /api/forge-mail/list?folder=&mode=&filter=&page=&limit=
  POST /api/forge-mail/draft/submit
  POST /api/forge-mail/draft/approve
  POST /api/forge-mail/send/cancel

Host -> 底座与可选 Host 服务（按服务可用性 fail-soft，不臆造方法）:
  iam.getView() / iam.getSession()                    // 仅当前员工身份与会话状态，不按邮箱查人
  credentials.<keychain 读取接口>                      // 钥匙串凭据，明文不落盘/不出 Host
  devopsWorkbench.getRequirements / readRequirementDetail / listRequirementAttachments
  gitee.read({ action, target, params })               // 只读动作，读信封含 succeeded/partial/failed/unknown

Client -> DSH 宿主（业务联动不跨过 Host 直连其他插件）:
  layout.selectPanel('forge-mail' | null)
  conversation.input.for(binding.ctx) / conversation.input.setDraft  // 仅草稿交接，禁止 submit/send
```

`forgeExperts` 不提供邮件插件可直接调用的「会诊」RPC；专家会诊只通过 DSH 主对话草稿交由专家插件原生入口完成。DOP/Gitee 证据接口只读且不修改外部系统；失败、缺字段或未安装时返回可区分的能力缺失状态，不伪造成功。

---

## 8. 权限、凭据与数据安全（IAM + 本地发前提示）

| 安全维度 | 处理策略 | 生命周期与失败行为 |
|---|---|---|
| 员工身份与邮箱凭据 | 所有邮箱读写、同步、发信与主对话交接前经 Host `iam` 服务校验当前员工会话；邮箱凭据仅通过底座 `credentials` 服务读取 Keychain SQLite 值级加密存储，不直接声明核心包依赖，不在配置、前端 `localStorage` 或日志出现明文口令/Token | IAM 未就绪或凭据失效/吊销时自动暂停同步与发送并给出重新认证引导，不退回匿名/本地登录态，不丢弃本地未发送草稿 |
| 本地索引与草稿 | 邮件本地缓存与 Keep-Alive 草稿存于插件自有用户隔离目录（或宿主 `storageDomain`），受操作系统用户权限保护；SQLite 使用遵循仓库存储约定 | 切换企业账号或退出登录时清理内存态与可重建缓存，不擅自删除未发送草稿 |
| 发信安全护栏（HITL + 本地提示） | AI 生成草稿默认进入「待确认」审批态；写信与审批阶段运行插件本地有上限的确定性规则（如敏感标识/密钥/卡号样例），命中时提示并可一键脱敏，高风险项须人工确认或修改；该提示不是 DLP、不宣称覆盖率 | 规则加载或执行失败时拒绝自动放行，提示用户人工核验收件人与附件；不将提示未命中表述为合规 |
| 企业能力边界 | 企业级 DLP、数据分类分级、组织目录与汇报关系由企业对应系统负责；`CORP-DSH-DESIGN-020` 策略模型不做 DLP，`forge-core-iam` 不提供任意发件人组织查询 | 需要此类能力时按外部依赖另行评审，不在邮件插件内伪造或绕过 |
| 审计日志 | 仅记录事件类型、邮件/草稿摘要哈希、审批动作、本地规则命中类别与操作时间，不记录正文与附件明文 | 遵循 `CORP-DSH-DESIGN-003` 本地审计留痕规范 |

---

## 9. 流程与状态机

```mermaid
flowchart TD
  A[增量同步新邮件] --> B[本地规则引擎分级 P0/P1/P2 + 当前员工 IAM 会话校验]
  B --> C[识别正文原生实体: DOP / Gitee / 专家会诊入口]
  C --> D[高密度 Zy-Mail 列表渲染 + 今日工作台聚合]
  D --> E{用户操作}
  E -->|直接阅读/处置| F[快捷回复 / 归档 / 标已处理 / 稍后提醒]
  E -->|点击只读联动锚点| G[Host devopsWorkbench / gitee 只读查询]
  E -->|请专家会诊 / 主对话交接| H[组装草稿并写入 conversation.input，切回主对话]
  G --> H2[一键带入只读证据附件生成回复草稿]
  E -->|悬浮/全屏写信| I[本地发前敏感信息提示与脱敏建议]
  H2 --> J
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
| 联动插件（DOP / Gitee / 专家）未安装、离线或服务未注册 | 可选 Host 服务缺失时降级为纯文本；专家入口转为主对话草稿交接或隐藏快捷入口，不影响邮件基础收发与阅读 | 隐藏不可用联动按钮或显示「模块未启用」轻提示 | 安装/启用对应扩展包后自动恢复联动 |
| IAM 未就绪、会话撤销或邮箱凭据失效 | Host 拒绝读写/发送/交接，保留未发送草稿；Client 不显示伪造身份或组织信息 | 提示「企业身份未就绪/请重新认证邮箱」 | IAM 重新就绪并核验成功后恢复，需重新核验授权范围 |
| 主对话输入框暂不可用或写入失败 | 不自动提交、不新建会话、不修改专家绑定；按子方案 08 重试挂载后回退剪贴板/手动复制摘要 | 显示「主对话输入框暂不可用，摘要已复制/可手动复制」 | 用户粘贴摘要或稍后重试；原草稿不被静默覆盖 |
| 可选宿主槽位（`settings.section.icon`、`sidebar.panellist.trailing`）未声明 | 仅降级对应图标/侧栏计数，其余功能正常 | 设置页无图标或邮件面板内显示计数 | 宿主升级声明槽位后自动注册 |
| 写信过程窗口异常刷新 | Keep-Alive 自动暂存草稿至本地存储 | 重开写信窗自动恢复上次未发内容 | 一键恢复或清空草稿 |
| 发信审批后发现收件人/内容有误 | 4.5s 内拦截 Host 投递队列，取消发送并还原为可编辑草稿 | 底部 Toast 倒计时提供「立即撤回」按钮 | 撤回后自动回到写信工作台修改 |
| 插件整体回退 | 从 `services/forge-desktop/enterprise-config.mjs` 扩展登记与 `deploy/build.json` 的 `desktopExtensions` 同步移除 `@heluo/forge-plugin-mail` | 下次发版后侧栏与 `main` 不再出现邮件入口，不影响宿主与其他插件 | 按既有 032 方案或保留的独立入口继续收发；不得两个入口同时注册 |

---

## 11. 可观测性与测试验收矩阵

### 11.1 关键可观测事件

| 事件名 | 关键字段（不含正文/隐私明文） | 用途 |
|---|---|---|
| `mail.sync.completed` | `durationMs`、`addedCount`、`errorCode?` | 监控增量同步健康度与延迟 |
| `mail.ui.density_render` | `viewportWidth`、`visibleRows`、`listMode` | 验证 13 寸屏高密度列表首屏承载效率 |
| `mail.linkage.triggered` | `targetPlugin`（`dop`/`gitee`/`expert_handoff`）、`action`、`latencyMs` | 度量只读联动与专家草稿交接使用率 |
| `mail.guard.hint` | `ruleCategory`、`isExternalRecipient`、`maskedByUser` | 观测本地发前敏感提示命中与脱敏建议采纳；不代表 DLP 覆盖率 |
| `mail.send.lifecycle` | `source`（`human`/`ai_approved`）、`undone`、`result` | 核验 HITL 审批闭环与误发撤回率 |

### 11.2 测试验收矩阵

| 层级 | 覆盖重点 | 验收标准 |
|---|---|---|
| 视觉与 Token 门禁 | 实现阶段为 `packages/forge-plugin-mail` 增加/接入静态门禁扫描 `client.js` 与样式：仅允许 `--dsw-*` 别名 Token，浅色/深色双主题对比度，macOS/Windows 窗口安全区；原型仅离线走查 | 0 硬编码品牌色/静态 Token 违规；侧栏注册 `forge-mail` 使用 DSH 线性图标；所有浮层点击外部与 `Esc` 可关闭。当前仓库尚无 `design-tokens.test.mjs`，不将原型纳入包门禁 |
| 空间布局与响应式 | 1280×800、1440×900、1920×1080 视口下邮件列表、审批台、2-Pane 知识台与全屏写信 | 1280×800 首屏展示 ≥5 封邮件且无横向滚动条；列表列宽严格锁定在 `276px–328px` |
| 状态与可逆性单测 | 4.5s Undo-Send、5s 归档/驳回/批量撤销、多选 `Shift/⌘` 与预设菜单、`稍后提醒` 召回 | 撤销后列表、角标、未读计数与详情区 100% 一致 |
| 插件装配与插槽契约测试 | Host manifest（`engines.dsh`、`private`、`exports`、`test`、`dsh.bundle.patch`、`dsh.client`）、`cordis.patch.yml` 的 `cordis:group` 与底座 gate、`sidebar.panellist`/`main` 同 key、`settings.section`/icon 同 id、`ctx.slots.inject` + disposer；无 `main.workspace`/`settings.sections`/`copilot.dock` 依赖 | 打包/登记/插槽契约测试通过；缺少可选槽位或可选 peer 服务时优雅降级、无控制台报错 |
| 原生联动与交接集成测试 | DOP 只读卡片与附件带入、Gitee 只读读信封（成功/部分/失败/未知）、专家入口转主对话草稿、`conversation.input` 草稿替换/追加/取消/未知草稿/服务缺失剪贴板兜底、IAM 失效拒绝 | 联动服务在线时全链路跑通（评测数据不得伪装企业实测）；服务缺失、读失败或 IAM 撤销时 fail-closed 或优雅降级；不自动发送、不直写其他插件状态 |

---

## 12. 打包、升级与未决事项

### 12.1 交付与分阶段实施建议

- **Phase 1（插件骨架与核心收发）**：落地 `@heluo/forge-plugin-mail` Host/Client 包与补丁登记（扩展表/构建配置）、`sidebar.panellist` + `main` + `settings.section` 注册、Zy-Mail 高密度列表页、阅读区、全屏写信与审批台；接入 IAM 会话门禁与底座 `credentials` 托管，配套包级 Token/插槽契约/单测。设置页与主对话入口走真实宿主服务。
- **Phase 2（原生联动与草稿交接）**：依次接入 DOP 只读服务、Gitee 只读读信封、专家会诊主对话草稿交接与本地发前敏感提示；打通 `conversation.input` 草稿交接（只写草稿、人工发送、冲突确认与剪贴板兜底）。
- **Phase 3（知识沉淀与平滑替换）**：上线 2-Pane 知识卡片与自然语言优先级规则，完成内网试点验证后逐步收敛独立 Zy-Mail 客户端分发通道。

### 12.2 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| Coremail 企业版 API 与现有 IMAP/SMTP 双通道在企业内网的最终鉴权与增量拉取配额 | 邮箱运维组 / 平台组 | Phase 1 同步引擎选型与轮询频率上限 |
| AI 代拟邮件经审批台人工确认后，是否需在邮件头写入自定义 `X-Xiaoyuan-Approval-Id` 审计标记 | 安全合规部 / 平台组 | 审计对账与合规留痕字段定义 |
| `@heluo/forge-plugin-mail` 是随通用员工包默认内置还是通过企业插件市场按需启用；与 `CORP-DSH-DESIGN-032` 旧入口的演替与下线条件 | 产品负责人 / 平台组 | 扩展登记、`deploy/build.json` 打包清单、安装包体积预算，以及禁止双入口并存的实施顺序 |
