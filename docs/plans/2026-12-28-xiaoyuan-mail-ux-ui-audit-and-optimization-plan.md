# 小原邮件 UI/UX 用户旅程摸底与 DSH Native 对标优化方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-053 |
| 文档名称 | 小原邮件 UI/UX 用户旅程摸底与 DSH Native 对标优化方案 |
| 版本 | V0.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 平台组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-28 |
| 门禁 | Wave 1（P0 + P1-A）与 Wave 2（P1-B，含 `D-01`–`D-04`、`D-06`–`D-12` 及 `040A`/`040B`/`040H`/`040I` 契约修订）已完成源码实现、离线全量验收、未修基线防回归证明与隔离 Mock IAM 沙箱 SQLite `v1 → v2` 启动迁移验证；修订后桌面端全旅程实机视觉验收、P2（`D-05` / Stage 1.5）、P3（Stage 2–4）与真实企业 IAM 联调仍待完成，默认启用红线保持不变 |

> **编制依据**：2026-12-28 在 macOS 本地隔离 Mock IAM 环境对已安装 `小原 Work`（`0.3.2-alpha-9.1`，主窗口 `1447×949`）执行 6 条只读/无副作用用户旅程探测、本地 `forge-mail.sqlite` 聚合统计核查、源码核验，以及对[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（`CORP-DSH-ARCH-011`）、[UI 设计规范](../design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）及子模块 `040A`–`040K`、[实施方案](2026-12-25-xiaoyuan-mail-implementation-plan.md)（`CORP-DSH-PLAN-050`）与[`dsh-mail` 整合吸收统筹规划](2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）的对标审查。
>
> **关联文档**：[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)、[模块 1 壳层与 Tokens](../design/xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)、[模块 2 高密度列表与阅读区](../design/xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md)、[模块 3 专注写信与发送安全](../design/xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md)、[模块 4 今日工作台与知识](../design/xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md)、[模块 5 原生生态联动](../design/xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)、[模块 6 安全、同步与传输](../design/xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md)、[模块 7 原生工具与 Skill](../design/xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)、[模块 8 Stage 1 实施合同](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、[模块 10 原生每日晨报](../design/xiaoyuan-mail-native-integration/10-native-daily-briefing.md)、[模块 11 桌面壳融合登录与保活](../design/xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)、[UI 设计规范](../design/ui-design-guidelines.md)、[实施方案](2026-12-25-xiaoyuan-mail-implementation-plan.md)、[`dsh-mail` 整合吸收统筹规划](2026-12-27-dsh-mail-absorption-master-plan.md)。

---

## 1. 摸底结论与基线概览

### 1.1 实机探测范围与事实口径

本轮摸底在运行中的 `小原 Work` 桌面端（`0.3.2-alpha-9.1`）以严格只读/无副作用方式完成（全程未点击「发送」、未修改真实邮件状态、未改动仓库代码、未保留活跃草稿），覆盖以下 6 条用户旅程：

1. **旅程 A — 文件夹切换与空态**：下拉菜单展开、收件箱 → 已发送 → 空草稿箱切换。
2. **旅程 B — 阅读区渲染与宽屏返回**：群发抄送邮件、含图表周报 HTML 邮件、正文引用图片的报告类邮件，以及 `1447px` 双栏模式下点击「返回列表」。
3. **旅程 C — 写信、联想与草稿**：触发「全部回复」写信面板、核验自身地址过滤、点击收件人输入框触发联想、执行「舍弃草稿」并核验 SQLite 无活跃草稿、打开并关闭本地「草稿」弹窗。
4. **旅程 D — 对话视图共存**：切换至已有对话会话，核查输入框工具栏是否仍存在旧版 `dsh-mail` 胶囊。
5. **旅程 E — 设置页对标**：对照宿主原生 `设置 → 企业账号` 与 `设置 → 小原邮件` 全页滚动内容。
6. **旅程 F — 窄窗响应与复原**：临时调整窗口至 `900×660` 检验单栏切换与顶栏布局，随后恢复至原始几何 `(65, 33, 1447, 949)`。

**事实口径标签**：下文统一区分四类依据——`[实机画面]`（桌面窗口逐帧截图实看）、`[本地库/日志]`（隔离 profile 的 `forge-mail.sqlite` 只读聚合统计）、`[源码核验]`（仓库精确文件与行号）、`[规范对标]`（与 `CORP-DSH-DESIGN-040`、`036`、`PLAN-051` 条款对照）。所有示例与描述均已脱敏，不含真实姓名、邮箱地址、主题、正文或凭据（占位域名统一使用 `corp.example`）。

**收尾确认**：探测结束后主窗口已恢复 `1447×949`，自动化会话已关闭，`mail_draft` 仅含 `cancelled: 2`（无 `editing` 草稿），`mail_send_job` 为 `0`，包含真实邮箱画面的临时截图已移入废纸篓。

### 1.2 已验证通过的基建亮点

- **登录与归属校验链路闭环**：Mock IAM 配合真实 Coremail XT5、`dn_email` 多字段归属核验与 2FA 30 天信任已实测打通。
- **详情懒加载与复杂 HTML 渲染良好**：`readMessage.jsp` 懒加载响应迅速，含复杂内联样式与进度条表格的 HTML 周报能完整保真呈现。
- **「全部回复」自身地址过滤生效** `[实机画面]`：对抄送包含本人的群发邮件触发「全部回复」时，当前账号已被正确剔除，未误加回抄送列表。
- **窄窗（`900×660`）响应式基线整洁** `[实机画面]`：宿主侧栏自动收起为图标轨，邮件顶栏无换行或裁切，列表正确退化为单栏视图。

---

## 2. 实机暴露缺陷与规范偏离清单

共识别 **12 项**问题，其中 **P0 4 项**（安全红线、数据截断、静默丢内容）、**P1 8 项**（功能断层、假配置、视觉与交互硬伤）。

### 2.1 总览表

| 编号 | 级别 | 类别 | 问题摘要 | 证据来源 | 核心落点 |
| --- | --- | --- | --- | --- | --- |
| D-01 | P0 | 安全 | `⌘Enter / Ctrl+Enter` 直接触发发送而非保存草稿 | `[源码核验]` `[规范对标]` | `Compose.tsx` |
| D-02 | P0 | 数据 | 收件人列表被截断（收件箱 31/50、已发送 4/50），详情不覆盖且同步会回覆盖 | `[实机画面]` `[本地库/日志]` `[源码核验]` | `routes.mjs` / `sync-runner.mjs` / `host-coremail.mjs` |
| D-03 | P0 | 功能 | 附件与内联 CID 图片静默丢失，报告类邮件正文呈空白区 | `[实机画面]` `[源码核验]` | `host-coremail.mjs` / `routes.mjs` / `html-sanitizer.mjs` |
| D-04 | P0 | 数据 | 文件夹未读数（`4`）与本地未读数（`0`）不一致，硬上限 50 封 | `[实机画面]` `[本地库/日志]` `[源码核验]` | `host-coremail.mjs` / `sync-runner.mjs` |
| D-05 | P1 | 架构 | 新旧双邮件插件共存割裂，对话输入框仍显示旧版 `dsh-mail` 胶囊 | `[实机画面]` `[规范对标]` | `PLAN-051` / `init-enterprise-plugin.mjs` |
| D-06 | P1 | 诚实性 | `syncIntervalSec` 与 `oabSyncIntervalSec` 为无效假配置，与空态文案矛盾 | `[实机画面]` `[本地库/日志]` `[源码核验]` | `index.mjs` / `Settings.tsx` / `host-coremail.mjs` |
| D-07 | P1 | UI | `1447px` 宽屏双栏下「返回列表」常驻且点击无响应 | `[实机画面]` `[源码核验]` | `layout.css` / `Reader.tsx` |
| D-08 | P1 | UX | 「已发送」列表全显示用户自己而非收件人 | `[实机画面]` `[源码核验]` | `MailList.tsx` / `routes.mjs` |
| D-09 | P1 | UX | 全屏写信遮挡原邮件、抄送芯片墙（6 行）、`showCcBcc` 耦合展开密送、`修订 1` 术语外泄 | `[实机画面]` `[源码核验]` | `compose.css` / `Compose.tsx` / `RecipientPicker.tsx` |
| D-10 | P1 | UI | `--fmail-overlay` 误用遮罩色致灰白层级倒置；iframe `#111827` 三色撞车 | `[实机画面]` `[源码核验]` | `tokens.css` / `html-sanitizer.mjs` |
| D-11 | P1 | IA | 服务器 `草稿箱` 与本地 `草稿` 双重割裂；文件夹排序反直觉且满屏 `(0)` | `[实机画面]` `[源码核验]` | `FolderPicker.tsx` / `routes.mjs` |
| D-12 | P1 | UI | 长抄送头占 9 行、双空态与孤字换行、设置页质感及按钮状态落后原生 `企业账号` | `[实机画面]` `[源码核验]` | `Reader.tsx` / `MailList.tsx` / `Settings.tsx` |

### 2.2 逐项详述

1. **D-01（P0）`⌘Enter / Ctrl+Enter` 误绑发送** `[源码核验]` `[规范对标]`
   - 位置：[Compose.tsx](../../packages/forge-plugin-mail/src/ui/Compose.tsx)（L297–L308，`handleSend()` 于 L301）。
   - 现象：`handlePanelKeyDown` 将 `(event.metaKey || event.ctrlKey) && event.key === 'Enter'` 直接绑定至 `handleSend()`。
   - 违背条款：`040A §5.2` 与 `040C §1` 明确要求该快捷键**仅保存草稿、不触发发送**；`036 §5.1` 禁止高风险写操作快捷键误触。
   - 修复要点：改为调用 `handleSaveDraft()`，并补充回归单测证明按键仅触发保存而不发起 `/drafts/:id/send`。

2. **D-02（P0）收件人摘要被截断，详情回读不覆盖且后续同步会回覆盖** `[实机画面]` `[本地库/日志]` `[源码核验]`
   - 位置：[routes.mjs](../../packages/forge-plugin-mail/src/routes.mjs)（L286–L288、L304–L313）、[sync-runner.mjs](../../packages/forge-plugin-mail/src/sync-runner.mjs)（L90–L91）、[host-coremail.mjs](../../packages/forge-plugin-mail/src/transport/host-coremail.mjs)（L901–L995）。
   - 现象：`forge-mail.sqlite` 聚合查询显示 `folder_id='1'`（收件箱）有 **31/50 封**、`folder_id='3'`（已发送）有 **4/50 封** `LENGTH(to_json) >= 240`，且已发送 `max_cc_len = 2`（全为空数组）。实机打开一封群发已发送邮件可见收件人末尾被截断成残缺地址。
   - 根因：① Coremail `mbox:listMessages` 返回截断的 `to` 字符串，`routes.mjs`（L304–L313）在 `readMessage.jsp` 懒加载返回完整列表时仅在 `existingTo.length === 0`（及 `existingCc.length === 0`）时写入；② `routes.mjs`（L286–L288）仅在 `body_html_sanitized IS NULL AND body_text IS NULL` 时调用 `readMessage.jsp`，历史已水合但地址仍截断的旧行永远不会重拉；③ **`sync-runner.mjs`（L90–L91）的 `ON CONFLICT` 更新条件为 `excluded.to_json NOT IN ('', '[]')`（`cc_json` 同理），会在下次「刷新同步」时用 `listMessages` 的截断摘要再次覆盖已水合的完整收/抄送列表**。
   - 修复要点：三处同步治理——① `routes.mjs` 在 `readMessage.jsp` 返回非空 `to` / `cc` 时无条件覆盖摘要字段；② 增加 `headers_hydrated`（或检测已水合旧行的截断标记）触发一次性重水合；③ `sync-runner.mjs` 在 `ON CONFLICT` 中保护已水合行的 `to_json`/`cc_json` 不被 `listMessages` 摘要回覆盖（并补充「详情水合 → 再次刷新同步 → 验证完整收件人未被回覆盖」回归用例）。

3. **D-03（P0）附件与内联 CID 图片静默丢失** `[实机画面]` `[源码核验]`
   - 位置：[host-coremail.mjs](../../packages/forge-plugin-mail/src/transport/host-coremail.mjs)（L882–L995）、[routes.mjs](../../packages/forge-plugin-mail/src/routes.mjs)（L373）、[html-sanitizer.mjs](../../packages/forge-plugin-mail/src/domain/html-sanitizer.mjs)（L84–L118、L201–L206）。
   - 现象：实机阅读某部门周报类邮件时，正文提示「如下，请查阅」，下方却为空白区域；无附件栏、无文件数量/名称提示，也无内联图片占位。列表行同样无附件标识。
   - 根因：① `host-coremail.mjs` 丢弃 `flags.attached` 与 `mail.attachments`，`routes.mjs`（L373）硬编码 `attachments: []`；② **`html-sanitizer.mjs`（L113–L115、L206）保留了剥离 `src` 的 `<img data-fmail-blocked-img="1">` 标签，无 `alt` 的替换元素在 Chromium 中呈 `0×0` 不可见**，违背 `040B §3.2`「替换为『外部图片已拦截』静态占位」的要求。
   - 修复要点：P1-A 先在 `html-sanitizer.mjs` 将被拦截 `<img>` 替换为非替换 `<span data-fmail-blocked-img="1">[图片已拦截：alt 或 外部图片]</span>`（立即对齐 `040B §3.2` 并消除空白黑洞）；P1-B 在同步修订 `040H` 后补齐 `hasAttachment` 与 `attachments[]` 元数据展示及「在企业邮箱网页版查看」引导；安全下载/预览按 Stage 3 推进。

4. **D-04（P0）未读数幽灵不一致与 50 封同步硬上限** `[实机画面]` `[本地库/日志]` `[源码核验]`
   - 位置：[host-coremail.mjs](../../packages/forge-plugin-mail/src/transport/host-coremail.mjs)（L882–L928，`start: 0` 于 L889）、[sync-runner.mjs](../../packages/forge-plugin-mail/src/sync-runner.mjs)（L30–L45）。
   - 现象：顶栏与 `mail_folder` 显示 `收件箱 (4)`，但本地 50 封收件箱邮件 `flags.read` 均为真（`unread_local = 0`）；左侧宿主栏「小原邮件」也无未读角标。
   - 根因：4 封未读位于最近 50 封之外的更早历史或子收件箱统计口径中，而 `syncMessages` 硬编码 `start: 0, limit: 50, nextCursor: null`，且 `sync-runner.mjs` 每次全量串行拉取全部 8 个文件夹、无游标增量同步、无未读筛选，使客户端永远无法看到这 4 封未读邮件。同时现行 Stage 1 合同（`040B §1.3`）规定不回写已读/未读，打开未读邮件亦不刷新未读态。
   - 修复要点：归入 P1-B（先同步修订 `040A §5.4`、`040B §1.3`、`040H §5.2`），接入远端分页/游标与未读筛选，按需新增 `POST /mail/v1/messages/:id/read-state`，并扩展 `sidebar.panellist.trailing` 渲染真实未读角标。

5. **D-05（P1）新旧双邮件插件共存割裂** `[实机画面]` `[规范对标]`
   - 位置：[整合吸收统筹规划](2026-12-27-dsh-mail-absorption-master-plan.md)（`PLAN-051 §4`）。
   - 现象：对话视图输入框工具栏仍展示旧版 `dsh-mail` 胶囊，与左侧栏新版「小原邮件」并行存在，且新版插件在对话主流程中完全没有入口。
   - 修复要点：按 `PLAN-051` 实施安装期冲突默认停用、`legacyConflict` 运行期检测退让，并交付 Stage 1.5 `ComposerCapsule` 与 `QuickOverlay`。

6. **D-06（P1）后台同步与通讯录刷新为假配置项** `[实机画面]` `[本地库/日志]` `[源码核验]`
   - 位置：[index.mjs](../../packages/forge-plugin-mail/src/index.mjs)（L150–L210）、[Settings.tsx](../../packages/forge-plugin-mail/src/ui/Settings.tsx)、[settings.mjs](../../packages/forge-plugin-mail/src/domain/settings.mjs)。
   - 现象：`syncIntervalSec`（`15–3600 秒`）与 `oabSyncIntervalSec`（`3600–86400 秒`）全仓仅读写 SQLite，没有任何后台同步定时器消费；`host-coremail.mjs` 默认 `supportsOab: false`，实测 `mail_oab_contact = 0`。同时空文件夹文案称「新邮件不会自动出现」，与设置页承诺矛盾。
   - 修复要点：实现受控后台同步定时器（仅连接态、非隐藏窗口或低频节流运行）；当 `supportsOab === false` 时隐藏或置灰通讯录周期设置，诚实标注「当前环境未接入企业通讯录，仅基于最近协作邮件联想」。

7. **D-07（P1）宽屏双栏下「返回列表」常驻且为死按钮** `[实机画面]` `[源码核验]`
   - 位置：[layout.css](../../packages/forge-plugin-mail/src/ui/styles/layout.css)（L115–L133、L681）、[Reader.tsx](../../packages/forge-plugin-mail/src/ui/Reader.tsx)。
   - 现象：`1447px` 双栏视图下阅读区左上角始终渲染「返回列表」，点击无任何效果。
   - 根因：`.fmail-back-btn { display: none; }` 定义于 L115，被文件后方同特异性的 `.fmail-btn { display: inline-flex; }`（L681）层叠覆盖；而 `onBack` 仅更新 `mobileView`，宽屏不消费该状态。
   - 修复要点：提高 `.fmail-back-btn` 隐藏规则优先级或调整至 `.fmail-btn` 之后，仅在 `max-width: 920px` 且 `data-mobile-view="reader"` 时显示。

8. **D-08（P1）「已发送」列表显示自己而非收件人** `[实机画面]` `[源码核验]`
   - 位置：[MailList.tsx](../../packages/forge-plugin-mail/src/ui/MailList.tsx)（L95–L126，`sender` 于 L98）。
   - 现象：切到「已发送」后所有行的首行发件人位均为当前用户本人姓名，完全无法分辨邮件发给了谁。
   - 修复要点：归入 P1-B（先同步修订 `040H` `GET /messages` 字段契约），补充精简 `toSummary`（或收件人列表摘要），当文件夹 `role === 'sent'` 时首行展示 `致：<收件人>`（多人时显示首位及人数）。

9. **D-09（P1）写信面板遮挡、抄送芯片墙与内部术语外泄** `[实机画面]` `[源码核验]`
   - 位置：[compose.css](../../packages/forge-plugin-mail/src/ui/styles/compose.css)（L1–L13）、[Compose.tsx](../../packages/forge-plugin-mail/src/ui/Compose.tsx)（L57、L322、L334–L345、L370）、[RecipientPicker.tsx](../../packages/forge-plugin-mail/src/ui/RecipientPicker.tsx)。
   - 现象：
     - `.fmail-compose-panel` 采用 `inset: 16px` 覆盖全工作区，回复时无法对照原邮件；
     - 群发邮件「全部回复」展开 20+ 抄送人为 **6 行**原始邮箱芯片（40+ 位时严重挤压正文区）；且 `Compose.tsx`（L57、L334–L345）将抄送与密送耦合在单一 `showCcBcc` 状态中——新建空写信时两者折叠，但**凡抄送非空（如「全部回复」）即强制把空置的 `密送` 行一并展开占高**；
     - 左下角（L370）直接展示数据库术语 **`修订 1`**，无 `040C §2.1` 要求的 1000ms 空闲自动保存与附件关键词提醒；
     - `RecipientPicker` 失焦 150ms 即收起候选下拉（切窗查询联系人时候选丢失），`oab_count = 0` 时无空态解释但占位词仍写「输入姓名、拼音或邮箱」；
     - 写信面板标题（L322）在「全部回复」场景下仍笼统显示「回复邮件」。

10. **D-10（P1）浮层灰白层级倒置与 iframe 三色撞车** `[实机画面]` `[源码核验]`
    - 位置：[tokens.css](../../packages/forge-plugin-mail/src/ui/styles/tokens.css)（L10）、[layout.css](../../packages/forge-plugin-mail/src/ui/styles/layout.css)（L33、L772）、[overlays.css](../../packages/forge-plugin-mail/src/ui/styles/overlays.css)（L19）、[compose.css](../../packages/forge-plugin-mail/src/ui/styles/compose.css)（L9、L267）、[html-sanitizer.mjs](../../packages/forge-plugin-mail/src/domain/html-sanitizer.mjs)（L201–L206）。
    - 现象：
      - `--fmail-overlay` 误绑定遮罩语义色 `var(--dsw-alias-bg-overlay)`，一次性污染 `layout.css`（L33/L772）、`overlays.css`（L19）与 `compose.css`（L9/L267）共 **5 处**浮层（toast、文件夹下拉、模态弹窗、写信面板与联想菜单），使下拉与草稿弹窗呈发灰发雾的中灰色，而弹窗内部空态卡片反而更暗，形成视觉层级倒置；
      - 沙箱 iframe 硬编码 `@media (prefers-color-scheme: dark)` 冷深蓝 `#111827`，与 DSH 中性深灰底色不协调；遇到自带白底的 HTML 周报时叠加出「深灰壳 + 冷蓝槽 + 纯白卡」三层割裂，且不跟随 DSH 应用内独立的明暗主题切换。
    - 约束提示：`packages/forge-plugin-mail/test/unit/design-tokens.test.mjs` 的 `LIVE_DSW_TOKENS` 白名单中**不存在 `--dsw-alias-bg-elevated`**，可用背景 Token 仅含 `--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-settings-card-fill`、`--dsw-alias-bg-overlay`。

11. **D-11（P1）双「草稿」概念混淆与文件夹排序反直觉** `[实机画面]` `[源码核验]`
    - 位置：[FolderPicker.tsx](../../packages/forge-plugin-mail/src/ui/FolderPicker.tsx)、[routes.mjs](../../packages/forge-plugin-mail/src/routes.mjs)。
    - 现象：顶栏既有服务器 `草稿箱 (0)` 文件夹，右侧又有独立「草稿」弹窗按钮（读取本地 SQLite 草稿），两者互不相通且无区分文案；下拉菜单中 `垃圾邮件`、`病毒文件夹` 排在 `待办事项`、`草稿箱`、`重要文件` 之前，且 7 个无未读文件夹全显示 `0`，缺少图标与分组分割线。

12. **D-12（P1）阅读区头部过重、空态细节粗糙与设置页质感差距** `[实机画面]` `[源码核验]`
    - 位置：[Reader.tsx](../../packages/forge-plugin-mail/src/ui/Reader.tsx)、[MailList.tsx](../../packages/forge-plugin-mail/src/ui/MailList.tsx)、[Settings.tsx](../../packages/forge-plugin-mail/src/ui/Settings.tsx)（L287–L295、L322–L329）。
    - 现象：
      - 40+ 抄送人全展开占 9 行，叠加工具栏与常驻安全横幅吃掉近 45% 阅读高度；
      - 切换文件夹时右侧清空成空白提示；空文件夹同时出现左右两套空态（「当前文件夹暂无邮件」+「选择一封邮件查看内容」），左侧文案末行出现孤字 `步。`；
      - `设置 → 小原邮件` 对比原生 `企业账号` 差距明显：缺少页标题（首张卡贴顶微裁切）、缺少 `● 已连接` 徽章与 `▸ 诊断` 抽屉、外层多套一层暗色底框；仅「保存设置」（L287–L295）带 `data-variant="primary"` 在 `!dirty` 禁用态下经 `opacity: 0.55` 呈显眼浅灰块，而「保存名单」（L322–L329）为普通次级按钮但缺少 `!dirty` 守卫（未改动也可点击），按钮层级与状态反馈不一致；时间参数直接裸露 `21600 秒`、`4500 毫秒`。

---

## 3. 对照高标准 DSH Native 方案的四维优化设计

### 3.1 功能（Functionality）

#### A. Stage 1 合同内抛光（P1-A，零契约突破）

- **内联拦截图片占位合规**：`html-sanitizer.mjs` 将被剥离 `src` 的 `<img>` 替换为非替换 `<span data-fmail-blocked-img="1">[图片已拦截：alt 或 外部图片]</span>`，严格兑现 `040B §3.2`。
- **写信与阅读区体验补齐**：非全屏右侧浮窗（`040C §2.1`）、1000ms 空闲自动保存、附件关键词提醒、`?` 快捷键帮助浮层（`040A §5.2`）、长收/抄送折叠与 `showCc`/`showBcc` 解耦、`RecipientPicker` 失焦与空态打磨。
- **配置项诚实闭环**：落实 `syncIntervalSec` 受控后台同步定时器或收敛为明确说明；按 `capabilities.supportsOab` 动态隐藏/置灰通讯录周期配置并说明当前仅支持最近协作联系人联想。
- **列表与设置页零契约抛光**：隐藏 `(0)` 未读计数、重排文件夹顺序并补齐图标与分割线、明确区分本地草稿与服务器草稿箱、对齐 `企业账号` 设置页视觉与修复「保存设置/保存名单」按钮状态。

#### B. Stage 1.x 契约增补扩展（P1-B，须先同步修订 `040A` / `040B` / `040H` 合同）

现行 `040B §1.1/§1.3`、`040A §5.2/§5.4` 与 `040H §5.2` 明确约定 Stage 1 不回写已读/未读、不绑定 `/` 检索、`GET /messages` 不含 `toSummary`/`hasAttachment`、`GET /messages/:id` 固定 `attachments: []`、`sidebar.panellist.trailing` 仅显示「需验证」。以下能力须**先完成合同增补评审**后再落地实施：

- **增量与分页同步**：对接 Coremail 分页/游标（支持「加载更早邮件」与未读筛选），解除 50 封硬上限；同步支持优先刷新当前文件夹并在顶栏展示「更新于 HH:mm」。
- **已读/未读双向闭环**：新增 `POST /mail/v1/messages/:id/read-state`，打开未读邮件或手动切换时同步本地与远端状态，并扩展 `sidebar.panellist.trailing` 显示真实未读角标。
- **附件元数据与已发送摘要**：`GET /messages` 增补 `toSummary` 与 `hasAttachment`；`GET /messages/:id` 解析 `mail.attachments` 并填充 `attachments[]` 元数据（文件名、MIME、大小、CID/普通区分）。后续 Stage 3 接入受控安全下载与预览。
- **本地搜索与快捷筛选**：顶栏支持 `/` 触发按发件人、主题与摘要（后续接入 FTS5 全文）的即时筛选，以及「仅未读 / 含附件」过滤芯片。

#### C. DSH Native AI 原生核心跃升（Stage 1.5–4 差异化能力）

- **Stage 1.5 — 对话融合与去重（`PLAN-051`）**：交付 `ComposerCapsule`（`conversation.input.left`）与 `QuickOverlay`（`shell.overlay`），接入 `POST /mail/v1/quick-summary`；安装期自动停用冲突旧版 `dsh-coremail` / `dsh-mail`，运行期通过 `legacyConflict` 动态退让防双胶囊。
- **Stage 2 — 原生邮件晨报与分诊卡（`040J`）**：在收件箱顶部与阅读区提供轻量 AI 摘要与动作分诊（需回复 / 仅知会 / 风险告警），支持每日可追溯晨报。
- **Stage 3 — 上下文无缝联动与知识沉淀（`040D` / `040E`）**：阅读区提供「引用到对话 / 提取待办 / 存入知识库」（经 Host DLP 审查与 `spam_state === 'clean'` 复核）；交付 FTS5 全文检索与「今日工作台」。
- **Stage 4 — Agent 工具与随包 Skill（`040G`）**：注册 `forge_mail_*` 工具（检索、读信、生成草稿，**实际发送仍强制经人类 UI 确认门禁**），并在装配前执行旧 `zy-mail` Skill 残留检查。

### 3.2 用户旅程（User Journey）

目标态重塑五段闭环，彻底消除「聊天」与「邮件」两张皮割裂：

```mermaid
flowchart LR
  A["冷启与首同步<br/>三段就绪条 + 进度范围"] --> B["每日收件分诊<br/>角标 -> 未读/今日/附件速扫"]
  B --> C["对话与邮件流转<br/>胶囊速览 / 一键引用到会话"]
  B --> D["边看边回与写信<br/>右侧浮窗 / 1s 自动保存 / 芯片折叠"]
  C --> D
  D --> E["安全投递与撤回<br/>Cmd+Enter仅保存 / 撤销倒计时 / 二次确认"]
  A -.-> F["异常原地自愈<br/>重新验证 / 网页版直达 / 复制原链接"]
  B -.-> F
  D -.-> F
```

1. **冷启 → 首同步**：复用原生 `企业账号` 的三段式状态条（`身份 → 邮箱连接 → 首次同步`），同步中给出清晰范围说明（如「已同步最近 50 封，可继续加载历史邮件」）。
2. **每日收件分诊**：左侧栏未读角标提示 → 进入收件箱默认按高信噪比扫描（支持未读/今日筛选）→ 重要或复杂邮件一键交由「小原」总结或起草回复。
3. **对话 ↔ 邮件无缝流转**：在主对话中通过输入框旁 `小原邮件` 胶囊速览未读与待审批发送单，无需频繁切离工作上下文。
4. **边看边回与安全投递**：宽屏点击「回复 / 全部回复」打开右下/右侧浮窗保留原邮件参照，必要时一键全屏；`⌘Enter` 仅保存草稿；点击「发送」进入可配置倒计时的撤销窗口（默认 `4.5 秒`），遇受保护收件人弹出明确摘要确认。
5. **异常原地自愈**：会话过期、附件/图片受限、内联链接被禁用或网络中断时，提供单一步骤原地动作（重新验证、在企业邮箱网页版查看原信）。若后续开放「复制原链接 URL」，须先修订 `040B §3.2` 并严格限定仅 `spam_state === 'clean'` 且协议白名单为 `http(s)://`。

### 3.3 用户体验（UX）

- **快捷键安全与 `?` 帮助面板**：`App.tsx`（L331–L350）已实现 `j/k/c/r/a/f` 快捷键，当前对照 `040A §5.2` 的实际缺口为：`⌘Enter / Ctrl+Enter` 误绑发送、缺失 `?` 帮助浮层及空态提示不完整。立即修正 `⌘Enter / Ctrl+Enter` 为仅保存草稿并补齐 `?` 快捷键总览浮层（`/` 搜索与 `u` 标已读/未读留待 P1-B 合同增补后启用）。
- **1000ms 空闲自动保存与人话状态**：用 `已保存 · HH:mm` / `正在保存…` / `有未保存修改` 替换数据库术语 `修订 1`；补充附件关键词提醒（`附件` / `附上` / `请查收` / `attached`）。
- **非遮挡写信与头信息折叠**：
  - 宽屏写信面板改为右下/右侧停靠浮窗，保留原邮件可读并支持一键切换全屏；标题精确区分「新邮件 / 回复 / 全部回复 / 转发」。
  - 阅读区收件人/抄送超过 2 行自动折叠为 `展开全部 N 人`；写信区超过 1 行收纳为 `+N 人`，将 `Compose.tsx` 的 `showCcBcc` 拆分为独立的 `showCc` / `showBcc`，避免「全部回复」有抄送时连带展开空置密送行。
- **安全提示降噪与可控透明度**：将常驻整行 `.fmail-security-note` 收敛为紧凑状态条/胶囊（如 `已拦截外部图片与链接 · 查看详情`），区分「外链」与「内联报告图」。P1-A 严格遵循 `040B §3.2` 彻底剥离 `href`、仅提供不可点击文本与「在企业邮箱网页版查看原信」引导；安全复制原始链接能力须在修订 `040B §3.2` 后，严格限定 `spam_state === 'clean'` 且仅允许 `http(s)://` 协议白名单，绝不向 `spam` 或非 HTTP 协议暴露原始 `href`。
- **双草稿心智统一**：明确区隔并命名本地未发草稿与服务器草稿箱（如 `本地草稿 (N)`），或在同一视图下以清晰分组呈现，避免切换困惑。
- **设置页去工程师化**：将 `21600 秒`、`4500 毫秒` 改造为自然语言预设（如 `关闭 / 3 秒 / 5 秒 / 10 秒` 与 `6 小时`）；增加 `▸ 诊断` 折叠抽屉（最后同步时间、各文件夹同步条数、OAB 能力位、最近错误码）；受保护收件人改为芯片/标签编辑器并补齐 `!dirty` 保存禁用守卫。
- **`RecipientPicker` 交互打磨**：窗口失焦时不直接销毁候选列表（仅在组件内聚焦切到其他元素或按下 `Esc` 时收起）；`oab_count === 0` 且无匹配时展示清晰空态说明，避免误导用户反复尝试拼音搜索。

### 3.4 UI 与视觉（UI / Visual Craft）

- **语义 Token 与层叠修复**：
  - `tokens.css`（L10）将 `--fmail-overlay` 从误用的 `var(--dsw-alias-bg-overlay)` 改绑至 `LIVE_DSW_TOKENS` 白名单内已登记的 `var(--dsw-alias-bg-layer-2)`（或 `var(--dsw-alias-bg-layer-1)` 配合强边框与阴影），一次性修复 `layout.css`（L33/L772）、`overlays.css`（L19）与 `compose.css`（L9/L267）共 5 处浮层，不破坏 `design-tokens.test.mjs`。
  - `layout.css` 修正 `.fmail-back-btn` 层叠顺序（提高特异性或置于 `.fmail-btn` 之后），确保宽屏双栏完全隐藏。
- **HTML 阅读器主题融合（严守 `sandbox=""` 隔离）**：`body_html_sanitized` 持久化于 SQLite 且沙箱隔离宿主 CSS，禁止向 `srcDoc` 拼任意字符串或在 `src/ui/` 引入裸 Hex。由 `html-sanitizer.mjs` 将暗底从冷蓝 `#111827` 改为中性深灰，并在生成模板内预置 `[data-fmail-paper="light"]` 与 `[data-fmail-paper="dark"]` 两组静态变量块；`Reader.tsx` 仅按固定枚举 `'light' | 'dark'` 切换 `<html>` 属性（配合「跟随应用 / 浅色纸面」切换按钮）。
- **高信噪比列表与导航**：
  - 建立清晰的已读/未读视觉层级（未读高亮加蓝点、粗体标题；已读降一级文字权重与对比度）；
  - 时间格式按相对时间简化（今日显示 `HH:mm`，昨日显示 `昨天`，年内 `MM/DD`）；
  - P1-B 合同增补后在已发送视图显示 `致：<收件人>`，并在列表行预留附件回形针槽位；
  - 文件夹菜单按常规心智重排（`收件箱 → 草稿箱 → 已发送 → 待办/重要 → 已删除 → 垃圾/病毒`），隐藏值为 `0` 的未读数字，补齐图标与分割线；宽屏（`>= 1280px`）可演进为极窄左侧文件夹导览轨替代下拉。
  - P1-B 合同增补后，顶栏中段利用空白区域布局搜索框 `/`、仅未读开关、`更新于 HH:mm` 与 `?` 快捷键按钮；宿主左侧栏「小原邮件」展示真实未读角标。
- **对齐原生 `设置` 页视觉规范**：移除 `.fmail-settings` 多余外层暗底框；补齐顶部 `小原邮件` 标题、三态连接指示（`● 已连接`）与 `▸ 诊断` 折叠区；统一主/次/禁用按钮样式（修正「保存设置」禁用态 `opacity: 0.55` 浅灰反白异常，为「保存名单」补充 `!dirty` 守卫）；表单行改为左标题说明、右控件对齐。
- **微排版与滚动条**：优化空态文案避免孤字换行（`步。`），空文件夹时隐藏右侧冗余的「选择一封邮件查看内容」提示；列表滚动条对齐 DSH 极细暗色风格。

---

## 4. 分阶段实施路线图与验收门禁

| 阶段 | 目标与建议周期 | 核心改动文件 | 自动化回归与实机验收判据 |
| --- | --- | --- | --- |
| **P0：立即止血**（1–2 天） | 消除误发隐患、收件人截断与同步回覆盖、死按钮与灰雾浮层 | `Compose.tsx`、`routes.mjs`、`sync-runner.mjs`、`layout.css`、`tokens.css`（及对应单测） | ① `⌘Enter / Ctrl+Enter` 仅触发保存草稿，未修版失败、修后通过；② 截断 `to/cc` 在 `readMessage.jsp` 后完整覆盖落库，再次「刷新同步」不被 `sync-runner.mjs` 摘要回覆盖，并验证历史截断旧行重水合与「全部回复」无残缺地址；③ `1447px` 下 `.fmail-back-btn` 不可见且 `900px` 阅读态可见；④ `--fmail-overlay` 改绑 `var(--dsw-alias-bg-layer-2)`（或 `layer-1`），通过 `design-tokens.test.mjs` 且 5 处浮层符合 DSH 暗色层级 |
| **P1-A：Stage 1 合同内抛光**（约 3–5 天） | 零契约突破，补齐 Stage 1 体验与合规缺口 | `index.mjs`、`html-sanitizer.mjs`、`Reader.tsx`、`FolderPicker.tsx`、`Compose.tsx`、`RecipientPicker.tsx`、`Settings.tsx`、`compose.css`、`list-reader.css`、`overlays.css` | ① 无 `alt` 被拦截 `<img>` 替换为 `<span data-fmail-blocked-img="1">` 占位块（符合 `040B §3.2`）；② 写信为非全屏浮窗+1s 自动保存+`showCc`/`showBcc` 解耦+芯片折叠+附件关键词提醒；③ 补齐 `?` 快捷键帮助浮层与空态文案；④ `syncIntervalSec` 接通受控定时器或诚实收敛假配置、`supportsOab: false` 时隐藏/置灰 OAB 周期；⑤ iframe 中性暗底与枚举级 `'light' \| 'dark'` 纸面切换；⑥ 隐藏 `(0)`、重排文件夹、区隔双草稿、设置页对齐 `企业账号` 与按钮 `!dirty` 守卫；⑦ 通过 `pnpm check` |
| **P1-B：Stage 1.x 契约增补扩展**（约 1 周） | 同步修订 `040A`/`040B`/`040H` 后补齐完整邮件基座 | 先修订 `040A`、`040B`、`040H`，再改 `host-coremail.mjs`、`sync-runner.mjs`、`routes.mjs`、`MailList.tsx`、`Reader.tsx`、`client.ts` | ① `GET /messages` 增补 `toSummary` / `hasAttachment`，「已发送」显示收件人且列表展示回形针；② `GET /messages/:id` 填充 `attachments[]` 元数据；③ 分页/游标与未读筛选解除 50 封上限；④ `POST /mail/v1/messages/:id/read-state` 打通已读双向同步与 `sidebar.panellist.trailing` 未读角标；⑤ 启用顶栏 `/` 检索与「仅未读 / 含附件」筛选 |
| **P2：Stage 1.5 对话融合与去重**（1–2 周） | 消除新旧插件共存割裂，建立对话轻交互面 | `scripts/init-enterprise-plugin.mjs`、`src/client.ts`、新增 `ComposerCapsule.tsx`、`QuickOverlay.tsx`、`capsule-overlay.css`、`routes.mjs`（`quick-summary`） | ① 安装期冲突停用与内存回滚单测全绿（符合 `PLAN-051`）；② 对话输入框仅存在单一「小原邮件」胶囊且无旧版冲突；③ 冷启动 `/availability` 与 `legacyConflict` 严格 fail-closed 退让 |
| **P3：Stage 2–4 AI 原生跃升**（按里程碑迭代） | 释放 AI-first 差异化能力与完整线程保真 | 按 `040D` / `040E` / `040G` / `040J` / `PLAN-050` 分包落地 | 原生每日晨报、FTS5 检索、一键引用到对话（经 Host DLP 审查）、待办/知识沉淀、`forge_mail_*` 工具与随包 Skill、完整 `inReplyTo`/引用/签名/富文本回复，以及经 `040B §3.2` 修订后的受控复制链接（限定 `spam_state === 'clean'` 且 `http(s)://`），均须通过各自阶段合同与企业实机联调门禁 |

### 4.1 风险与取舍说明

- **Coremail 服务端差异**：不同版本的 XT5/企业邮箱对 `flags.attached`、`mail.attachments`、`OAB` 与已读状态写回字段可能存在差异；P1-B 实施前需在已连接测试账号下以只读抓包/样本单测锁定真实字段契约，未知能力按能力位显式降级，禁止伪造成功状态。
- **P0 与 P1 拆分交付**：建议先提交体量小、风险极低的 P0 修复 PR（含 5 个源码文件与针对性回归单测），快速收敛安全、数据截断/回覆盖与明显视觉缺陷；再按 P1-A（零契约突破）→ P1-B（先修订合同再实现）分批推进，避免单 PR 变更面过大或越界改契约。
- **默认启用红线**：按[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)，在 P0 与核心 P1（尤其 D-01～D-06、D-08～D-10）闭环并通过实机验收前，不建议将 `@heluo/forge-plugin-mail` 在正式 `vX.Y.Z` 版本中切换为默认启用。

---

## 5. 实施进展与验收状态

### 5.1 已完成范围（Wave 1 + Wave 2）

- **P0 与 P1-A（`D-01`–`D-04`、`D-06`–`D-12`）**：
  - `⌘Enter / Ctrl+Enter` 改为仅保存草稿（含 IME 组合态保护）；
  - 修复收/抄送摘要截断，详情回读无条件覆盖完整地址且同步冲突更新不回覆盖已水合字段；
  - `html-sanitizer.mjs` 将被拦截 `<img>` 替换为 `<span data-fmail-blocked-img="1">` 占位并支持历史缓存 HTML 原地升级，暗底改为中性深灰且支持 `light` / `dark` 枚举级纸面切换；
  - 修复宽屏 `.fmail-back-btn` 层叠显示与 `--fmail-overlay` 灰雾层级倒置（改绑 `var(--dsw-alias-bg-layer-2)`）；
  - 写信窗改为可切换全屏的停靠浮窗，解耦 `showCc` / `showBcc`，补齐 1000ms 空闲自动保存、附件关键词提醒、人话保存状态、`RecipientPicker` 失焦与空态打磨；
  - 接入受控后台同步定时器并按 `supportsOab` 诚实收敛 OAB 周期；补齐 `?` 快捷键帮助浮层；重排文件夹、隐藏 `(0)` 计数并区隔本地草稿与服务器草稿箱；对齐设置页原生布局与「保存设置 / 保存名单」禁用守卫。
- **P1-B（Stage 1.x 契约修订与完整邮件基座）**：
  - 同步修订 [模块 1（040A V2.3.0）](../design/xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)、[模块 2（040B V2.4.0）](../design/xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md)、[模块 8（040H V1.1.0）](../design/xiaoyuan-mail-native-integration/08-v1-implementation-contract.md) 与 [模块 9（040I V0.4.0）](../design/xiaoyuan-mail-native-integration/09-sqlite-data-model.md)；
  - SQLite 实施 `schema_version = 1 → 2` 幂等前向迁移（在 `mail_message` 新增 `has_attachment` 与 `attachments_json` 两列）；
  - 传输层与路由补齐 Coremail 远端游标分页（`加载更早邮件`）、常规/内联/超大附件元数据归一化、`POST /mail/v1/messages/:id/read-state` 已读回写、顶栏 `/` 元数据检索与「未读 / 有附件」筛选、「已发送」收件人摘要 `toSummary` 以及 `sidebar.panellist.trailing` 未读角标（`99+` 封顶，`需验证` 优先）。

### 5.2 已验证证据

- `[离线单测]` `pnpm --filter @heluo/forge-plugin-mail check && pnpm --filter @heluo/forge-plugin-mail test`：`4 generated files match source`、`typecheck` 通过，**80/80 通过**（0 失败，1.33s）。
- `[离线单测]` `DSH_INSTALL_REHEARSAL=0 pnpm check`（Node `24.22.3`，跳过本机 CLI `0.4.0-rc.1` 与锁定 `.dsh-version` `0.3.0-rc.2` 漂移预演）：静态与文档门禁全部通过（`docs: ok`、`repo: ok`、`bundles: ok`、`version: ok`），全仓 **9355 用例**（**9291 通过**、**0 失败**、64 跳过，53.11s）。
- `[防回归对照]` 将 6 份新增/扩展回归测试在未修基线 `83afc024` 隔离副本上运行，结果 **28 通过 / 11 失败**，确认回归用例能捕获原缺陷。
- `[本地库/日志]` 隔离 Mock IAM 沙箱启动时，既有 `forge-mail.sqlite`（初始 `schema_version = 1`，100 封缓存邮件）自动完成 `v1 → v2` 前向迁移并生成 `has_attachment` / `attachments_json` 列。

### 5.3 待验证与延期项

- **修订后桌面端全旅程实机视觉验收**：隔离 Mock IAM 沙箱待完成 MFA 后逐屏核验侧栏未读角标、顶栏搜索与筛选、附件元数据栏、拦截图片占位、浮窗写信与 `?` 帮助面板、设置页与窄窗布局；真实 Coremail 远端翻页、已读回写与附件元数据实测仍待验收。
- **P2（`D-05` / Stage 1.5）**：对话输入框 `ComposerCapsule`、`QuickOverlay`、`POST /mail/v1/quick-summary`、`legacyConflict` 与安装期旧插件冲突停用（暂缓，避让在途安装器 PR）。
- **P3（Stage 2–4）**：每日晨报（`040J`）、今日工作台/待办/知识库/FTS5（`040D` / `040E`）与 `forge_mail_*` 工具及随包 Skill（`040G`）。
- **企业联调与发版制品**：真实企业 IAM 联调、正式安装包构建与跨平台（macOS / Windows / 国产 Linux）实机验收；托管 CI 在最新 PR head 上的完整 `0.3.0-rc.2` 安装预演。
