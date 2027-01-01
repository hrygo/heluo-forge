# `dsh-mail` 插件整合吸收与全局统筹规划方案（HeLuoForge 唯一真源）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-051 |
| 文档名称 | `dsh-mail` 插件整合吸收与全局统筹规划方案（HeLuoForge 唯一真源） |
| 版本 | V1.3.1 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 平台组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | 以 HeLuoForge 为唯一真源，将上游 Zy-Mail `packages/dsh-mail`（`dsh-coremail`）的对话内轻交互能力与诊断哲学整合吸收至 `@heluo/forge-plugin-mail`，并建立安装期冲突插件默认停用与平滑退场治理机制 |
| 最后更新 | 2026-12-27 |
| 门禁 | 本方案为统筹规划与实施蓝图，不代表 Stage 1.5 代码或安装器冲突停用改造已落地。所有 Stage 1 基础契约仍以[模块 8](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md) 为唯一权威（Stage 1.5 新增端点与字段以增量附录形式登记）；安装期旧插件默认停用须在 `scripts/init-enterprise-plugin.mjs` 离线单测与回滚测试全绿后方可合入；`deploy/build.json` 默认启用切换（A5）必须独立合入且严格晚于 M2 实机验收与 `ABS-01`–`ABS-05` 全绿 |

> **唯一真源声明（Single Source of Truth）**：即日起，小原 Work（DSH）生态内的所有邮件插件架构设计、交互规范、接口契约、安全红线、安装冲突治理与演进路线，**唯一以 HeLuoForge 仓库**（[主设计方案 `CORP-DSH-DESIGN-040`](../design/xiaoyuan-mail-native-integration.md)、[实施方案 `CORP-DSH-PLAN-050`](2026-12-25-xiaoyuan-mail-implementation-plan.md) 及本方案 `CORP-DSH-PLAN-051`）为权威真源。上游 `Zy-Mail/packages/dsh-mail`（`dsh-coremail`）进入维护冻结期，不再作为任何新能力、协议或界面规范的定义源。
>
> **编制依据**：[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[模块 1 壳层与导航](../design/xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)（`040A`）、[模块 5 原生生态联动](../design/xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)（`040E`）、[模块 7 原生工具与 Skill](../design/xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)（`040G`）、[模块 8 Stage 1 实施合同](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)（`040H`）、[模块 11 桌面壳融合登录与保活](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)（`040K`）、[实施方案与演进路线](2026-12-25-xiaoyuan-mail-implementation-plan.md)（`CORP-DSH-PLAN-050`），以及上游 `Zy-Mail/packages/dsh-mail`（`dsh-coremail@2.1.1`）全量代码盘点。
>
> **关联文档**：[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)、[模块 1 壳层与导航](../design/xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)、[模块 5 原生生态联动](../design/xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)、[模块 7 原生工具与 Skill](../design/xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)、[模块 8 Stage 1 实施合同](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、[模块 11 桌面壳融合登录与保活](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)、[实施方案与演进路线](2026-12-25-xiaoyuan-mail-implementation-plan.md)。

## 1. 背景诊断与全局统筹目标

### 1.1 双轨现状与核心矛盾

1. **原生底座已成形，但缺“对话内轻交互面”**：HeLuoForge 已在 PR #1342 落地 `@heluo/forge-plugin-mail` 的 Stage 1（M0 桌面壳融合登录桥 + M1 离线安全核心 + M2 方案 P2 传输与保活契约），具备左侧栏主面板（`sidebar.panellist` + keyed `main`）与设置页（`settings.section`）。但用户在主对话流中处理日常工作时，缺乏输入框旁的未读/草稿微感知与焦点邮件速览入口。
2. **外挂适配器交互成熟，但存在跨进程割裂**：上游 `dsh-mail`（`dsh-coremail@2.1.1`）在对话轻交互体验上已高度打磨（`conversation.input.left` 悬浮胶囊、`shell.overlay` 三区快捷面板、Pin 穿透固定、三级高度自适应、草稿审批中继横幅与分组件诊断），但其底层依赖本机 `127.0.0.1` loopback 探测、子进程 CLI、外部独立 Tauri App（`desktop-ipc` / `zy-mail://` Deep Link）与独立登录态，无法融入企业 IAM、共享 DLP 与原生工作台。
3. **双插件并存存在体验与安全冲突**：若用户环境中同时启用旧版 `dsh-mail`（`dsh-coremail`）与原生 `@heluo/forge-plugin-mail`，将导致 `conversation.input.left` 出现双邮件胶囊、`shell.overlay` 与全局快捷键互相抢占、双套未读数来源不一致、以及旧版 `zy-mail` CLI Skill 遮蔽原生能力等问题。

### 1.2 全局统筹原则

- **唯一真源收敛**：所有面向 DSH 的邮件插件能力统一收敛至 `HeLuoForge/packages/forge-plugin-mail`；旧版 `dsh-mail` 只做兼容退场，不再平行演进。
- **吸收精髓、剥离外壳**：完整吸收 `dsh-mail` 的对话胶囊、三区快捷浮窗、焦点排序、草稿审批中继与分组件诊断哲学；彻底剥离其外部 CLI、子进程、Deep Link、loopback 探测与离线包解压逻辑。
- **安装即治理（冲突默认停用）**：在员工包安装与升级入口（`scripts/init-enterprise-plugin.mjs`）建立确定性冲突治理机制——**当启用 `@heluo/forge-plugin-mail` 且检测到冲突旧版插件（`dsh-coremail` / `dsh-mail`）时，安装器自动将旧版插件设为默认停用**，保留用户磁盘与 `~/.zymail` 独立 App 数据且支持安装失败原子回滚。
- **安全与阶段门禁零妥协**：吸收的对话轻交互面严格遵守 `040A`/`040E`/`040H` 红线——冷启动严格服从 `/mail/v1/availability`（`visible === true && reachable === true`）fail-closed 零挂载门禁、仅挂载有后端支撑的真实功能（零假按钮）、全量使用 `--dsw-*` 语义 Token 与 `.fmail-*` 作用域；Stage 1.5 不向主对话注入任何邮件正文或文本，所有主对话 Prompt/引用注入统一按 `040E` 在 Stage 3 经 Host 专用端点执行 `spam_state === 'clean'` 复核与 `ctx.policy.scanContent` fail-closed 检查。

### 1.3 非目标与边界声明（Non-Goals）

1. **不迁移 `~/.zymail` 本地数据**：本方案不读取、导入或修改独立 Tauri App 的 `~/.zymail` 本地缓存、未发草稿、受保护名单、本地标签或同步游标。独立 App 与 `@heluo/forge-plugin-mail` 各自独立运行，邮件事实以企业 Coremail 服务端为准。
2. **多 DSH Profile 严格隔离**：安装期冲突停用仅作用于当前目标 Profile（`package.json` 的 `dsh.profile.bundles` 与该 Profile 的 `cordis.yml`），绝不跨 Profile 修改同机其他未启用原生邮件的 Profile。
3. **市场自装与 Track B 用户退场边界**：未通过员工包脚本升级、仅通过 DSH 插件市场或 Track B `link` 自装旧版 `dsh-coremail` 的存量用户，在 Stage 1.5–3 依靠运行期防重引导条（§4.3）完成可视化迁移引导，并在 Stage 4 通过企业市场下架完成统一退场。

## 2. 终态架构：双交互面、单一权威底座

整合吸收完成后，`@heluo/forge-plugin-mail` 在小原 Work 内呈现**双交互面、单一权威底座**形态：

```mermaid
flowchart TB
  subgraph UI["@heluo/forge-plugin-mail 前端（单一 MailSharedStore + --dsw-* Tokens + /availability fail-closed）"]
    direction LR
    MP["工作台面 (Main Panel)<br/>sidebar.panellist + keyed main<br/>高密度列表 / 沙箱读信 / 纯文本写信 / SendGate"]
    CS["对话轻交互面 (Conversation Surface)<br/>conversation.input.left + shell.overlay<br/>状态胶囊 / 元数据检索 / 焦点速览 / 审批中继（Stage 3 起含 DLP Prompt 注入）"]
    ST["设置与诊断面 (Settings)<br/>settings.section (order: 58)<br/>邮箱连接 / 同步与撤销 / 受保护名单 / 冲突与组件诊断"]
  end

  subgraph HOST["Host 唯一权威服务 (/mail/v1)"]
    API["现有 29 个 /mail/v1/* 端点 + /availability + 新增 POST /mail/v1/quick-summary<br/>逐请求实时 IAM 校验 + 账号隔离 + 动态冲突探测（Stage 3 增补 Host DLP 注入端点）"]
    DOM["领域核心与安全门禁<br/>SendGate / ctx.policy DLP / SpamAuthority / 确定性排序 / 零正文审计"]
    DB["统一 STRICT SQLite（Stage 1.5 沿用 v1 零 Schema 变更；Stage 2–4 增量演进至 v4）<br/>+ 方案 P2 host-coremail + ping 保活 + M0 壳内登录桥"]
  end

  MP --> API
  CS --> API
  ST --> API
  API --> DOM
  DOM --> DB
```

- **状态单一来源**：工作台面、对话轻交互面与设置页共用 `src/client.ts` 中的单一 `MailSharedStore`。登录态变化、未读数刷新、待审确认单/活跃发送作业、IAM 登出或切号（Host `iam.watch(signal)` 与 Client `/api/forge-iam/events` SSE 联动）在三个界面间瞬时同步，消除双份轮询。
- **原生视图跳转替代 Deep Link（可选降级）**：原 `dsh-mail` 中点击邮件、草稿中继或底部 Dock 触发的 `zy-mail://` Deep Link，重构为通过 `MailSharedStore` 写入目标定位信号（`openMessageId`、`openDraftId`、`activeView`），并在宿主公开提供 `@deepseek-ai/dsh-client-layout`（可选注入）时调用 `layout.selectPanel('forge-mail')`；若宿主未提供 `layout` 服务，则优雅降级为轻提示引导用户点击左侧栏「小原邮件」入口（不强依赖私有 API）。定位信号为**一次性消费**（主面板读取后立即清空），目标对象已删除或转为垃圾邮件时回退至默认列表并轻提示。

## 3. `dsh-mail` 资产全景处置矩阵

对上游 `Zy-Mail/packages/dsh-mail`（`dsh-coremail@2.1.1`）全部源码与能力执行 MECE 拆解，逐项明确处置方式与在 HeLuoForge 中的落点：

| 上游模块 / 资产 | 处置决策 | HeLuoForge 目标落点与重构约束 |
| --- | --- | --- |
| `client.js`：输入框悬浮胶囊（`MailFloat`）、未读/草稿微徽标、新邮件到达脉冲 | **吸收重构** | 新建 `packages/forge-plugin-mail/src/ui/ComposerCapsule.tsx`；受 `/mail/v1/availability` fail-closed 约束后挂载可选槽位 `conversation.input.left`（`order: 25`）；移除内联样式与硬编码色值，改用 `.fmail-capsule` + `--dsw-*`；`⌘+点击` 与直达图标经可选 `layout` 切至原生 `forge-mail` 主面板 |
| `client.js`：三区快捷浮窗（`MailOverlay`）、Pin 穿透固定、三级高度密度（`normal/compact/minimal`）、键盘与 IME 防误触 | **吸收重构** | 新建 `src/ui/QuickOverlay.tsx` 与 `src/ui/styles/capsule-overlay.css`（并加入 `src/client.ts` `injectMailStyles()` 拼接数组）；受 `/availability` 约束后挂载可选槽位 `shell.overlay`（`order: 80`）；Pin 态外层 `pointer-events: none` 不挡聊天输入；按阶段门禁逐批点亮 Zone 1–3，严禁渲染无后端支撑的假按钮 |
| `client.js`：草稿审批中继横幅（`RelayBanner`）与主对话 Prompt 注入 | **分阶段吸收加固** | **Stage 1.5**：仅交付直连 `mail_send_confirmation` 与 `mail_send_job` 的只读中继横幅与跳转主面板（零主对话注入）。**Stage 3（`040E`）**：经 `conversation.input.left` 槽位 props 可选接入 `inputActions.captureInsertion()` / `insertText()` 及剪贴板兜底，且所有写入主对话内容必须先经 Host 专用端点（如 `POST /mail/v1/quote-inject`）完成 `spam_state === 'clean'` 复核与 `ctx.policy.scanContent` fail-closed 校验 |
| `setup.mjs`：`readNotifications` 与 `readRecentMails` 焦点排序与关键词检索 | **吸收重写** | 在 `src/routes.mjs` 新增 `POST /mail/v1/quick-summary`（Body `{ q?: string }`，避免敏感检索词落入 GET URL 日志），由 Host 直接查询本地 SQLite 返回计数与按确定性规则排序的 Top 8 纯元数据摘要，彻底移除对 `127.0.0.1` loopback HTTP 的抓取 |
| `status.mjs`：分组件诚实状态诊断与可操作 `next_action` | **吸收哲学** | 复用既有 `BootstrapSnapshot`（`account` / `bound` / `auth` / `transport` / `sync` 与 `authCopyFor()`），仅增量追加 `legacyConflict` 字段；仅在已挂载后的设置页与浮窗运行期异常态分组件呈现，不合成伪绿灯 |
| `skill.mjs`：Skill 遮蔽/冲突与一致性检测 | **吸收至 Stage 4** | 迁移至 Stage 4（`040G`）随包 Skill 注册与旧 `zy-mail` Skill 残留强拒预检门禁 |
| `native-app.mjs`、`desktop-ipc.mjs`、`coexistence-attach.mjs`、`forge.mjs` | **彻底剥离** | 原生插件不依赖外部独立 Tauri App，不调用 `desktop-ipc` / `zy-mail://` Deep Link，不暴露无鉴权 `/dsh-mail/forge-*` 路由 |
| `runner.mjs`、`launch.mjs`、`host-node.mjs`、`offline.mjs`、`email-routes.mjs`、`guide-route.mjs`、`assets/install-guide.html` | **彻底剥离** | 零 `subprocess` / `shellEnv` 注入，零外部 CLI 子进程调用，零离线包解压；认证由 M0 桌面壳隔离窗与内部 IPC 独占 |

## 4. 安装期冲突治理：旧版插件默认停用机制

为确保老用户从 `dsh-mail`（`dsh-coremail`）向 `@heluo/forge-plugin-mail` 平滑迁移、零双胶囊冲突且零数据破坏，建立**“安装期强制默认停用 + 运行期兜底防冲突 + 原子回滚”**三层治理闭环。

### 4.1 冲突插件识别清单

由 HeLuoForge 统一维护冲突旧插件标识表（作为安装器常量与测试真源），严格区分包名层与 Cordis 行层：

- **Profile Bundle 包名层（匹配 `package.json` `dsh.profile.bundles`）**：`dsh-coremail`、`@heluo/dsh-coremail`（若存在历史私版）
- **Cordis 配置行层（匹配目标 Profile `cordis.yml` 与 `--dump-config` 输出）**：行 `id` 为 `dsh-mail` 或 `include:dsh-mail`，或其 `name` 路径指向 `dsh-coremail` / `dsh-mail` 模块（注：上游 `cordis.patch.yml` 的实际结构为 `{ id: dsh-mail, name: ./src/index.mjs, config: {}, disabled: false }`，不可仅按 `row.name === 'dsh-mail'` 匹配）

### 4.2 安装期轻量停用规则（干脆收敛，零冗余机制）

因旧版 `dsh-mail` 存量用户极少，安装期冲突处理追求**轻量与干脆**：在 `scripts/init-enterprise-plugin.mjs` 封装极简公共函数，于 **`installFoundation` 完整路径的 L4541 选择不变量校验之后（紧邻 L4564–4575 `disabledExtensions` 块）** 与 **已装底座 `!anyWrite` 快速增量路径（L6496 附近）** 统一调用，**不引入持久化备份文件、额外 CLI 逃生/恢复参数或桌面迁移弹窗**：

1. **精确触发门禁**：仅当 `incomingExtensions.has(MAIL_PACKAGE) && !disabledExtensions.has(MAIL_PACKAGE)` 且目标 Profile 的 `dsh.profile.bundles` 实际包含 `@heluo/forge-plugin-mail` 时执行冲突扫描；若邮件扩展位于 `disabledExtensions`、因 `webmailUrl` 不可达被 L6175 提前裁除、或当前交付包未包含邮件扩展，则一律跳过，绝不误停用旧插件。
2. **干脆停用、按需改写、内存快照回滚**：检测到 §4.1 冲突旧插件时直接停用——
   - **Profile Bundle 层**：复用既有 `deselectExtensionBundles(profile, conflictingBundles)` 从目标 Profile `package.json` 的 `dsh.profile.bundles` 移出 `dsh-coremail`（不执行 `pnpm remove`、不删磁盘文件）。
   - **Cordis 配置层（有行才写）**：仅当目标 Profile `cordis.yml` 中**实际存在匹配 §4.1 的活动行**时，才将其置为 `disabled: true`（复用既有 `literallyDisabled` 校验）；若仅通过 bundle patch 注入、用户 `cordis.yml` 中无手写行，则不触碰 `cordis.yml`。
   - **双路径内存快照回滚与零数据侵扰**：严禁触碰独立 App 的 `~/.zymail` 目录；不落盘持久化备份文件。`installFoundation` 路径将移出的冲突 bundle 并入 `deselectedDisabledBundles`（由 L4689 `restoreDeselectedExtensionBundles` 自动还原），并在改写 `cordis.yml` 前于内存暂存原字节、失败时 `restoreBytes` 还原，确保满足 L4718 `restoredSelectionMatches` 与 `readDump() === oldDump` 断言而不锁死 Profile；`!anyWrite` 快速增量路径同样在停用至 `verify` 之间通过轻量 `try/catch` 内存快照原样还原。
3. **一行日志即可（覆盖 `--dry-run` 双出口）**：正常执行输出一行简洁中文摘要（如 `冲突治理：已停用旧版冲突插件 dsh-coremail（dsh-mail）`）；`--dry-run` 在 `!anyWrite`（L6455）与 `anyWrite`（L6601）两个返回分支共用同一只读检测函数输出对应预演摘要（如 `dry-run：将停用旧版冲突插件 dsh-coremail（dsh-mail）`），零文件写入。

### 4.3 运行期第二道防线（手动重开与自装用户兜底）

若用户通过 DSH「插件」页手动重新启用了旧版 `dsh-mail`（或未走员工包安装器而自装了旧版）：

- **Host 逐请求动态探测**：`@heluo/forge-plugin-mail` 在每次处理 `GET /mail/v1/bootstrap` 时**实时只读**调用 `ctx.get('zymail')`（避免因 `dsh-mail` 在 `ctx.inject(['tools', 'skills', 'subprocess'])` 回调内延迟注册导致的冷启动竞态假阴性），返回 `legacyConflict: { detected: boolean, pluginId: string | null }`（探测到 `zymail` 服务且未暴露具体包名时固定回填 `pluginId: 'dsh-mail'`；若用户在会话中途手动开启或停用旧版，原生客户端不依赖跨插件实时事件，在挂载完成、打开主面板/设置页、窗口重新聚焦/`visibilitychange` 或点击引导条「重新检测」时触发 `GET /mail/v1/bootstrap` 刷新并更新退让/恢复态）。
- **Client 冷启动 fail-closed 与响应式全量退让**：`src/client.ts` 保持既有 `/availability` 通过后一次性调用 `mountSlots()` 的生命周期不变，但 **`mountSlots()` 成功后立即触发一次 `store.refreshBootstrap()`**（并在已挂载期间监听 `window.focus` / `visibilitychange` 轻刷新）。`ComposerCapsule`（`conversation.input.left`，`order: 25`）与 `QuickOverlay`（`shell.overlay`，`order: 80`，与上游 `dsh-mail` 同序）均订阅 `MailSharedStore` 并严格 **fail-closed**：在 `snap.bootstrap === null`（首帧未就绪）或 `snap.bootstrap.legacyConflict?.detected === true` 时，**胶囊与浮窗双双返回 `null`、不注册或立即注销全局快捷键监听、重置浮窗展开态并暂停 `quick-summary` 轮询**，杜绝冷启动双胶囊闪现与漏判；侧栏主面板与设置页保持 100% 正常工作，并在主面板顶栏与设置页「邮箱连接」卡片展示可关闭提示：“检测到旧版 `dsh-mail` 插件仍在运行，建议在插件管理中停用旧版以启用原生对话快捷入口。”
- **Stage 4 强门禁衔接**：进入 Stage 4 挂载原生 `forge_mail_*` 工具与随包 Skill 时，按 `040G §4` 执行旧 `zy-mail` CLI / 旧 Skill 残留预检，彻底消除 Skill 遮蔽。

## 5. 分阶段统筹演进路线（融入 `CORP-DSH-DESIGN-040` / `PLAN-050`）

本规划作为现有四阶段路线的增量增强，不破坏已冻结的 Stage 1（M0/M1/M2）合同，新增 **Stage 1.5** 承接对话轻交互面与安装期冲突治理，并将 `dsh-mail` 的高阶交互能力按底层就绪度对齐至 Stage 2–4。**Stage 1.5 的工程研发（A1–A4）与 Stage 2（`040J`）设计评审可并行推进，互不阻塞**；仅生产默认启用切换（A5）受 M2 实机验收与 `ABS-01`–`ABS-05` 双门禁约束。

| 阶段 | 前置门禁 | 对话轻交互面与冲突治理交付范围 | `dsh-mail` 退场状态 |
| --- | --- | --- | --- |
| **Stage 1.5（对话胶囊与冲突治理）** | 研发合入（A1–A4）无前置阻塞；默认启用切换（A5）须满足 **Stage 1 M2 真实企业 IAM + Coremail 实机验收通过且 `ABS-01`–`ABS-05` 全绿** | 落地安装器双路径冲突检测与旧版默认停用（`init-enterprise-plugin.mjs`）；新增 Host `POST /mail/v1/quick-summary` 与 `/bootstrap` `legacyConflict` 动态探测；上线 `ComposerCapsule` 与 Stage 1.5 轻版 `QuickOverlay`（未读/草稿徽标、元数据检索、确定性焦点列表、只读审批中继与跳主面板）；通过独立 PR（A5）移出 `deploy/build.json` 的 `disabledExtensions` 默认启用 | `Zy-Mail/packages/dsh-mail` 进入冻结维护期；新装/升级自动默认停用旧版（不修改上游 `Zy-Mail` 仓库文档，真源同步收敛于 HeLuoForge） |
| **Stage 2（V1.x 原生每日晨报）** | M0-B 宿主能力探针通过 + `040J` 升评审稿 | 在 `QuickOverlay` Zone 2 点亮 **卡片 1「今日聚焦简报」**（含时间×范围分段筛选），消费 `040J` 原生晨报与研判数据 | 停止向 DSH 用户推荐 `dsh-coremail` |
| **Stage 3（V2.0 工作台与生态联动）** | FTS5 / 附件 / `conversation.input` / peer 只读联审 + `040D`/`040E` 升评审稿 | 点亮完整 Zone 1–3：P0/P1 与待办/附件角标、FTS5 全库检索、5 大快捷指令卡（经 Host 专用 DLP 端点校验后写入主对话）、底部 5 视图 Dock（`今日/写信/草稿/待办/知识` 切换主面板子视图） | `dsh-coremail` 仅保留独立 App 历史兼容 |
| **Stage 4（V2.x 原生工具与 Skill）** | `040G` 5 项立项门禁通过 | 快捷指令卡 Prompt 全面切换至原生 `forge_mail_*`（10 工具）+ 6 文件随包 Skill；激活旧 `zy-mail` Skill/CLI 残留强拒预检 | `dsh-coremail` 正式标记 deprecated 并从企业市场清单下架（独立 Tauri App 不受影响） |

### 5.1 Stage 1.5 接口、排序与状态契约

1. **新增聚合端点 `POST /mail/v1/quick-summary`**：
   - **鉴权与作用域**：逐请求校验实时 IAM 身份与 `x-heluo-mail: 1` 请求头；未登录或无权返回 `401` / `403`（`code: 'IAM_DENIED'`），严禁接受客户端传入 `accountId`。
   - **Request Body**：`{ q?: string }`。可选 `q` 经 `trim()` 后最大 64 字符（超长、非字符串 `q` 或非法 JSON 请求体均返回 `400`），服务端转义 SQL `LIKE` 通配符（`%`/`_`/`\`），仅匹配当前账号 `spam_state === 'clean'` 邮件的 `subject` 与 `from` 元数据（**不穿透正文**），不落入 HTTP 访问日志。返回条数固定上限 `limit = 8`。
   - **Stage 1.5 确定性 SQL 排序**：鉴于 SQLite v1 尚无 Stage 2/3 的晨报与 P0/P1 字段，Stage 1.5 固定按 `is_read ASC, received_at DESC, id DESC` 排序（14 级智能排序留待 Stage 2–3 表结构就绪后接入）。
   - **Response JSON Schema**：
     - `counts`: `{ unreadClean: number, activeDrafts: number, pendingConfirmations: number, activeJobs: number }`（账号级全局统计，不受检索词 `q` 过滤影响；`unreadClean` 严格限定 `spam_state === 'clean'`；`activeJobs` 统计 `SendJobSnapshot['state']` 处于 `pending_undo | ready | sending | sent_unknown` 的作业）。
     - `relayBanner`: `{ kind: 'confirmation' | 'job', id: string, draftId: string, state: string, label: string, cancelBefore: string | null } | null`（账号级全局状态，不受 `q` 过滤影响，仅只读展示与跳主面板；当待确认单与活跃发送作业并存时，按 `pending_undo`（带撤销倒计时）> `sent_unknown` > 其余按最近更新时间倒序的确定性优先级取首条）。
     - `items`: 最多 8 条纯元数据数组（唯一受检索词 `q` 过滤的字段），每项严格限定 `{ id, folderId, subject, from: { name, email }, receivedAt, isRead }`，**严禁返回 `snippet`、`body_text` 或 `body_html`**。
2. **`GET /mail/v1/bootstrap` 增量兼容**：
   - 完整复用既有 `BootstrapSnapshot`（`account` / `bound` / `auth` / `transport` / `capabilities` / `settings` / `sync`）与 `authCopyFor()` 文案映射，仅增量追加 `legacyConflict: { detected: boolean, pluginId: string | null }`（探测到 `ctx.get('zymail')` 且无显式包名时固定回填 `'dsh-mail'`）。
3. **客户端状态矩阵、刷新与密度断点**：

| 运行状态 | `ComposerCapsule` 表现 | `QuickOverlay` 表现 | 刷新与清理动作 |
| --- | --- | --- | --- |
| 冷启动 `/availability` 未通过（`visible !== true \|\| reachable !== true`） | **零挂载、零样式**（严格 fail-closed） | **零挂载** | 按既有 `REACHABILITY_RETRY_DELAYS_MS` 退避重试 |
| 已挂载但首次 `GET /bootstrap` 尚未返回（`bootstrap === null`） | 返回 `null`（fail-closed，防双胶囊闪现） | 返回 `null` 且不注册快捷键 | `mountSlots()` 成功后立即触发一次 `store.refreshBootstrap()`，待返回确认无冲突后再渲染 |
| 已挂载后 `IAM_DENIED` / IAM 登出或切号（Host `iam.watch(signal)` + Client `/api/forge-iam/events`） | 立即清空角标与未读数 | 立即自动关闭 | `AbortController` 取消全部在途请求，停止 `quick-summary` 轮询定时器并复位 `5s` 活跃作业短轮询（仅在重新登录/切号就绪且非 `legacyConflict` 时恢复），清空 `quickSummary`、搜索词 `q`、导航信号与 `relayBanner` |
| `auth.state === 'needs-login'` / `reason === 'session-expired'` | 显示柔和状态点（不显示伪 `0` 未读） | 展示 `authCopyFor()` 诚实提示与「登录 / 重新验证」按钮 | 暂停 `quick-summary` 轮询直至重新连接 |
| 浏览器 `offline`（已挂载工作台后瞬断） | 保留挂载，显示离线灰点 | 展示只读缓存或离线提示，不卸载工作台 | 暂停轮询；`online` 事件仅在未处于 `IAM_DENIED`、`needs-login` 且 `legacyConflict.detected !== true` 时触发立即刷新 |
| `legacyConflict.detected === true` | 返回 `null`（不渲染） | 返回 `null` 并注销全局快捷键监听 | 暂停 `POST /mail/v1/quick-summary` 轮询并重置浮窗展开态；主面板与设置页展示可关闭旧版停用引导 |

- **刷新与防抖**：展开浮窗立即拉取一次；检索输入防抖 `250ms` 并以 `AbortController` 丢弃过期响应；有活跃发送作业时 `5s` 短轮询，常态 `60s` 后台静默刷新；`document.hidden === true` 或 `offline === true` 时暂停轮询。
- **三级视口高度密度断点**：`normal`（视口高度 `>= 680px`，完整展示头栏 + 检索 + 中继横幅 + Top 8）；`compact`（`520px–679px`，收紧行高与间距，列表展示 Top 5）；`minimal`（`< 520px`，折叠次要元信息，仅保留头栏 + 中继横幅 + 紧凑列表 Top 3）。

## 6. Stage 1.5 工程 WBS 与验收矩阵

### 6.1 WBS 工作包明细与执行依赖

执行依赖拓扑：`A1 → (A2 ∥ A3) → A4 → [M2 真实企业 IAM + Coremail 实机验收通过 & ABS-01~05 全绿] → A5（独立发布 PR）`。

| 工作包 | 目标文件路径（HeLuoForge 相对路径） | 核心改动与交付 |
| --- | --- | --- |
| **A1：文档真源同步** | `docs/plans/2026-12-27-dsh-mail-absorption-master-plan.md`（本文）、`docs/design/xiaoyuan-mail-native-integration.md`、`docs/design/xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md`、`docs/design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md`、`docs/plans/2026-12-25-xiaoyuan-mail-implementation-plan.md` | 登记 `CORP-DSH-PLAN-051`；在主设计 `040` 补录双交互面总览；在 `040A` 增补 `conversation.input.left` 与 `shell.overlay` 的 Stage 1.5 槽位、隔离契约及 `QuickOverlay` 展开态快捷键与宿主/OS 冲突避让规则；在 `040H` 增补 v1.5 增量接口附录；在 `PLAN-050` 引用本方案与 Stage 1.5 里程碑（严格收敛于 HeLuoForge 仓内，不修改上游 `Zy-Mail` 仓库） |
| **A2：安装期轻量冲突停用** | `scripts/init-enterprise-plugin.mjs`、`tests/init-enterprise-plugin.test.mjs` | 维护 §4.1 冲突清单；封装极简停用函数并在 `installFoundation`（L4541 选择校验之后）与 `!anyWrite` 快速增量路径（L6496 附近）双点接入：仅当 `incomingExtensions.has(MAIL_PACKAGE) && !disabledExtensions.has(MAIL_PACKAGE)` 且目标 Profile 实际启用邮件时，移出 `dsh-coremail` 并仅在 `cordis.yml` 存在活动匹配行时置 `disabled: true`（不落盘备份文件、不增额外 CLI 参数）；双路径以内存快照确保异常回滚满足 `restoredSelectionMatches` 与 `oldDump` 断言且 `--dry-run` 双出口一致输出预演摘要；补齐双路径实装、幂等、`webmailUrl` 不可达/未启用豁免、`--dry-run` 与当次失败回滚单测 |
| **A3：Host 聚合与冲突探测** | `packages/forge-plugin-mail/src/routes.mjs`、`src/index.mjs`、`src/ui/types.ts`、`test/integration/routes-and-ui.test.mjs` | 新增 `POST /mail/v1/quick-summary`（符合 §5.1 Schema、排序、纯元数据零正文、通配符转义与 IAM 隔离）；`/bootstrap` 增量增加逐请求只读 `ctx.get('zymail')` 探测的 `legacyConflict` 字段 |
| **A4：对话胶囊与轻浮窗 UI** | `packages/forge-plugin-mail/package.json`、`packages/forge-plugin-mail/src/client.ts`、`src/ui/ComposerCapsule.tsx`、`src/ui/QuickOverlay.tsx`、`src/ui/styles/capsule-overlay.css`、`test/unit/capsule-overlay.test.mjs` | 严格服从 `/availability` fail-closed 后可选挂载 `conversation.input.left`（`order: 25`）与 `shell.overlay`（`order: 80`）槽位，并在 `mountSlots()` 成功后立即触发 `store.refreshBootstrap()`（配合 `focus`/`visibilitychange` 轻刷新）；在 `package.json` 与 `src/client.ts` 可选注入 `layout`（含无 `layout` 降级）；将 `capsule-overlay.css` 加入 `injectMailStyles()` 数组；全量 `--dsw-*` Token + `.fmail-*` 隔离；按 `040A` 绑定展开态快捷键，实现 Pin 穿透、三级密度断点、IME/键盘防误触、只读审批中继以及 `bootstrap === null` / `legacyConflict` 全量 fail-closed 退让（含快捷键注销与暂停轮询）；执行 `node --run build`（`scripts/build.mjs`）更新 `lib/client.js` |
| **A5：默认启用切换与回滚门禁** | `deploy/build.json` | **`alpha`（`0.4.0-rc.2`）分支已按项目负责人 2027-01-01 决定提前移出 `disabledExtensions` 默认启用**；正式 `vX.Y.Z` 发版准出仍须满足 M2 实机验收与 `CORP-DSH-ARCH-011 §3` 红线。若放量异常，单行将 `forge-plugin-mail` 加回 `disabledExtensions` 即可止血，极少数受影响存量用户在 DSH「插件」页手动重开 `dsh-coremail` 即可 |

### 6.2 Stage 1.5 准出验收矩阵

| 门禁 ID | 验收项 | 可判定通过标准 |
| --- | --- | --- |
| `ABS-01` | 安装期轻量冲突停用与幂等性 | 目标 Profile 已安装并启用 `dsh-coremail` / `dsh-mail` 时，分别在首次安装路径与已装底座增量升级路径执行 `init-enterprise-plugin.mjs` 启用 `@heluo/forge-plugin-mail` 后，`dsh.profile.bundles` 移除 `dsh-coremail`、存在活动行的 `cordis.yml` 置 `disabled: true`（无独立行则不改写 `cordis.yml`）且 `--dump-config` 校验无活动旧行；连续执行两次幂等无报错；用户 `~/.zymail` 目录零改动 |
| `ABS-02` | 豁免、`--dry-run` 双出口与当次失败回滚 | `@heluo/forge-plugin-mail` 位于 `disabledExtensions`、因 `webmailUrl` 不可达被裁除或未随包时，旧插件保持原状不被停用；`--dry-run` 在 `!anyWrite` 与 `anyWrite` 双分支均零文件改动并输出预期中文预演摘要；`installFoundation` 与快速增量路径中途注入异常时，`package.json` 与 `cordis.yml` 均完整回滚且不触发维护锁锁死 Profile |
| `ABS-03` | 运行期冷启动防闪现与双活防重 | `mountSlots()` 后未拿到首次 `/bootstrap` 响应前胶囊与浮窗严格 fail-closed 零渲染；手动重开 `dsh-mail` 导致 `ctx.get('zymail')` 存在时（含延迟注册场景），原生插件主面板与设置页正常，响应式隐藏胶囊与 `shell.overlay` 浮窗、注销全局快捷键，并展示中文停用引导；停用旧版并回焦刷新后自动恢复 |
| `ABS-04` | 对话胶囊与轻浮窗合规 | 冷启动 `/availability` 未通过前零槽位零样式；零内联裸色值、全量 `--dsw-*` Token 与 `.fmail-*` 作用域；Pin 态不阻断聊天输入框点击与打字；三级高度断点（`>=680` / `520–679` / `<520`）符合契约；IME 组合态按 `Enter`/`Esc` 不误触；零 Stage 2–4 假按钮与零主对话注入；`node --run check` 与 `node --run test` 全绿 |
| `ABS-05` | 安全、账号隔离、参数校验与垃圾过滤 | `POST /mail/v1/quick-summary` 未登录或 IAM 失权返回 `401`/`403`（`IAM_DENIED`）；`q` 超 64 字符、非字符串或非法 JSON 返回 `400`；SQL `LIKE` 通配符（`%`/`_`/`\`）按字面量转义匹配；`counts` 与 `relayBanner` 不受 `q` 过滤影响且满足 `pending_undo > sent_unknown > 其余按更新时间倒序` 优先级；账号 A 请求（含携带账号 B 独有主题关键词）仅返回 `200` 且零包含账号 B 的计数、确认单与邮件摘要；`spam`/`unknown` 邮件既不出现在列表也不计入未读数；响应体严禁含 `snippet`/`body_text`/`body_html`；IAM 经 Host `iam.watch(signal)` 推送登出或切换主体视图时完成一次 `reset('initial')` 清理（停 keepalive、中止后台任务、重置 transport），Client 经约定状态通道（当前为只读 `EventSource('/api/forge-iam/events')`，异常回退轮询与 `401`/`403` 清理）立即关闭浮窗、中止在途请求、停止轮询并清空内存快照与浏览器暂存，后续任意 Mail API 仍返回 `401`/`403` |

## 7. 风险控制与待裁定项

1. **避免过早停用导致断档**：严格执行研发（A1–A4）与放量（A5）解耦；在 M2 真实企业 IAM + Coremail 实机验收通过并经独立 PR 合入 A5 之前，`forge-plugin-mail` 保持在 `disabledExtensions` 中，安装器绝不自动停用存量 `dsh-mail`。
2. **宿主槽位版本漂移**：`conversation.input.left`、`shell.overlay` 与 `layout` 一律以可选注入消费；Stage 3（`040E`）引入主对话注入时 `inputActions` 亦经槽位 props 可选接入；若未来 DSH 升级调整槽位或签名，对话轻交互面平滑降级，不影响主面板收发核心。
3. **跨仓口径收敛边界**：严格遵守单一真源原则，不在 A1 阶段修改上游 `Zy-Mail` 仓库（包括 `Zy-Mail/packages/dsh-mail/README.md`），所有规范、接口契约与里程碑同步均收敛在 HeLuoForge 仓库内。

| 编号 | 待裁定事项 | 责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `051-Q1` | 确认企业内网是否存在除 `dsh-coremail` / `dsh-mail` 之外的历史内部包名或旧版插件 ID 需纳入冲突停用清单 | DSH 平台组 / 邮件插件组 | A2 安装器改造开工前 |
| `051-Q2` | 确认 Stage 1.5 保持“零主对话 Prompt 注入”（全部延后至 Stage 3 `040E`），还是经策略合规组特批在 Stage 1.5 增量开放“纯文本标题/发件人引用”（若特批，须同步新增 Host `POST /mail/v1/quote-inject` DLP 端点与对应验收门禁） | 策略合规组 / 产品负责人 | A3 后端与 A4 前端开工前 |
