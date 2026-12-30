# 小原邮件 DSH 插件全栈体验优化设计与差距分析

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-046 |
| 文档名称 | 小原邮件 DSH 插件全栈体验优化设计与差距分析 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 负责 | 小原邮件模块（代拟） |
| 编制 | 代拟 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 门禁 | 待界定 |
| 模块状态 | Stage 1–4 后端与核心页面已局部实装；UX 深化设计与全量视觉基线（Stitch 2902248921727723040）定稿待迭代实施（未触及业务代码） |

> **编制依据**：基于 2026-12-30 多源只读核验成果编制——① `HeLuoForge` 仓库 `@heluo/forge-plugin-mail` 与 `@heluo/forge-ui` 源码及离线单测；② 本机运行态 `小原 Work`（原生 `@heluo/forge-plugin-mail`）、`DeepSeek Harness` 与 `小原 Mail` 后台无抢焦点只读观测；③ 参考 Stitch 项目 `2044796599449471543`（独立原生端 `Opt-01`–`Opt-19`）与目标 Stitch 项目 `2902248921727723040`（`01`–`03`、`F1`–`F15`、`DESIGN.md`、`docs/dsh-mail-full-optimization-plan.md`）；④ `Zy-Mail` 仓库 `packages/dsh-mail` 宿主集成契约。
>
> **关联文档**：[小原邮件原生集成主设计](xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、[模块 1 壳层与 Tokens](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)（`040A`）、[模块 2 列表与阅读区](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md)（`040B`）、[模块 3 写信与发送安全](xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md)（`040C`）、[模块 4 工作台与知识规则](xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md)（`040D`）、[模块 8 Stage 1 实施合同](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)（`040H`）、[模块 10 原生每日晨报](xiaoyuan-mail-native-integration/10-native-daily-briefing.md)（`040J`）、[插件统一 UI 框架与公共组件规范](plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[产品 UI 设计规范](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（`CORP-DSH-ARCH-011`）、[UI/UX 摸底与优化方案](../plans/2026-12-28-xiaoyuan-mail-ux-ui-audit-and-optimization-plan.md)（`CORP-DSH-PLAN-053`）、[`dsh-mail` 整合吸收统筹规划](../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）。

## 1. 背景与基线核验

### 1.1 四类事实口径划分

本方案严格区分四类核验证据，不将离线单测、设计稿或历史状态等同于企业生产就绪：

| 事实类别 | 核验对象与关键事实 | 边界说明 |
| --- | --- | --- |
| **① 源码实现与本地离线单测** | `packages/forge-plugin-mail` 已实装 Stage 1–4 关键切面：SQLite `schema_version = 8`（29 张 `STRICT` 表 + 22 索引）、`src/routes/*.mjs` 领域路由、7 枚只读原生工具（`forge_mail_*`）与随包 Skill、`MailAuthOnboardingCard`、`MailChatCards`、`ComposerCapsule`、`QuickOverlay`、4 大主工作区组件（`MailList`/`Reader`/`Compose`/`TodayWorkbench`/`TodosPanel`/`KnowledgeWorkbench`/`PriorityRulesPanel`/`TemplatesPanel`）、`BriefingDrawer`/`GlobalSearchModal`/`RecallModal`/`AttachmentLightbox`，以及安全 HTML 富文本撰写与草稿附件暂存（`ComposeRichEditor` / `mail_draft_attachment`）、本机受控附件缓存与主进程流式落盘下载（`mail_attachment_cache` / `stream-download`，退役 `kind: 'binary'`，`#1408`）、零外部依赖本机办公文档预览与多附件 ZIP 打包（`#1407`）；`@heluo/forge-ui` 提供 57 项 `LIVE_DSW_TOKENS` 与 `--fui-*` 语义层 | 全部位于 `HeLuoForge` 仓库离线代码与单测层；本设计落盘不改动任何业务代码 |
| **② 本机运行态后台只读观测** | ① `小原 Work`（主窗 `1447×949`）已加载原生 `@heluo/forge-plugin-mail`（侧栏 `小原邮件` `order: 30`，顶栏 4 Tab 已实装，`ComposerCapsule` 与 3 段式 `QuickOverlay` 可展开）；② `DeepSeek Harness` 独立宿主对话输入框仍挂载旧版 `dsh-mail` 胶囊，实证 `D-05` 在独立 DSH 宿主上仍存在；③ `小原 Mail` 独立桌面进程仅作外部对照参照 | 观测全程零切前台、零焦点抢占、零写操作；实机暴露收发箱 3 层堆叠、阅读器工具栏拥挤、`今日聚焦` 渲染 4 个全 `0` 大圆角统计盒及 `QuickOverlay` 挤压与空 `0` 指标等 UX 差距 |
| **③ Stitch 基线与目标画布** | 参考项目 `2044796599449471543` 覆盖独立原生桌面端 `Opt-01`–`Opt-19` 工艺基准；目标项目 `2902248921727723040` 完成 `DESIGN.md`、`docs/dsh-mail-full-optimization-plan.md`、`01`–`03` 基线及 `F1`–`F15` 全量 DSH 融合界面设计 | `01`/`02` 为历史 Stage 1 基线，`03` 忠实还原 `v0.3.2` 实机 7 类 UX 断点，`F1`–`F15` 为目标实现设计稿 |
| **④ 仍待实机与企业联调项** | `M0-B` 宿主能力探针在锁定基线下的复测（定时调度、主对话推送、宿主通知与 `ctx.llm` 公开契约）、真实企业 IAM 与 Coremail M2 联调、桌面端流式下载/原生文件动作与上传代理重建 `.app` 与企业实机验收、真实桌面宿主亮暗双模式与 S5 卡片目视验收 | 在未完成真实企业联调与 UI 门禁前，`@heluo/forge-plugin-mail` 继续受限于默认禁用红线 |

### 1.2 `CORP-DSH-PLAN-053`（`D-01`–`D-12`）实测核对

| 编号 | 问题描述（`CORP-DSH-PLAN-053` 原义） | `packages/forge-plugin-mail` 源码状态 | 实机观测与目标设计收口（Stitch `2902248921727723040`） |
| --- | --- | --- | --- |
| `D-01` | `⌘Enter / Ctrl+Enter` 直接触发发送而非保存草稿 | **源码已修**：`Compose.tsx` 仅保存本地草稿，发送须经 `SendGate` C3 | `F2` 保留并显式标注 C3 不可绕过门禁 |
| `D-02` | 收件人摘要被截断，详情回读不覆盖且后续同步会回覆盖 | **源码已修**：`routes.mjs` 与 `sync-runner.mjs` 保护已水合收/抄送列表 | `F1` 保持长收/抄送摘要折叠与详情完整展示一致 |
| `D-03` | 附件与内联 CID 图片静默丢失 | **源码已修**：`html-sanitizer.mjs` 替换为 `span[data-fmail-blocked-img]`；Stage 3 已补附件元数据、代理与 `AttachmentLightbox` | `F5` `QuickOverlay` 补齐 SVG 纸夹附件图标；`F15` 对齐 `AttachmentLightbox` 安全契约 |
| `D-04` | 文件夹未读数与本地不一致，同步硬上限 50 封 | **源码已修**：已接入远端游标分页、`POST /read-state` 与 `sidebar.panellist.trailing` 角标 | `F1` 补齐底部单行 `36px` 分页/加载更多与批量已读/未读；`F6` 同步胶囊未读态 |
| `D-05` | 新旧双邮件插件共存割裂，对话输入框残留旧版胶囊 | **局部残留**：`小原 Work` 实机已切换原生胶囊，`DeepSeek Harness` 实机仍显示旧版 `dsh-mail` 胶囊 | `F3` 呈现跨宿主旧扩展冲突停用引导，`legacyConflict` 运行期 fail-closed 退让 |
| `D-06` | `syncIntervalSec` 与 `oabSyncIntervalSec` 为无效假配置 | **源码已修**：受控后台同步定时器与 `supportsOab` 能力分支已接入 | `F3` S3 设置分区优先展示同步预设，隐藏底层秒/毫秒输入框，仅在折叠抽屉提供诊断明细 |
| `D-07` | `1447px` 宽屏双栏下「返回列表」常驻且为死按钮 | **源码已修**：`.fmail-back-btn` 仅在 `<= 920px` 且 `data-mobile-view="reader"` 渲染 | `F4` 补齐 `<= 920px` 单栏钻取与返回控件显隐验证 |
| `D-08` | 「已发送」列表首行全显示用户自己而非收件人 | **源码已修**：`role === 'sent'` 首行渲染 `致：<收件人>` 摘要 | `F1` 固化已发送摘要显示规范与头像呈现 |
| `D-09` | 全屏写信遮挡原邮件、抄送芯片墙、`showCcBcc` 耦合及 `修订 1` 外泄 | **源码已修**：非阻塞右侧抽屉、`showCc`/`showBcc` 解耦、折叠芯片与去内部术语 | `F2` 补齐 `/` 快捷模板、附件拖拽与 `等待回复` 开关 |
| `D-10` | `--fmail-overlay` 误用遮罩色致灰白层级倒置；iframe `#111827` 三色撞车 | **源码已修**：`tokens.css` 绑定 `var(--dsw-alias-bg-layer-2)`；`html-sanitizer.mjs` 改中性深灰 `#232324` + `data-fmail-paper` 切换 | `DESIGN.md` 与 `F4` 全量对齐 `DSH_LIGHT_PALETTE` / `DSH_DARK_PALETTE` |
| `D-11` | 服务器 `草稿箱` 与本地 `草稿` 割裂；文件夹排序反直觉且满屏 `(0)` | **源码已修**：文件夹重排并隐藏 `(0)`，区隔本地草稿与服务器草稿箱 | `F5` `QuickOverlay` 隐藏实机仍出现的 `未读 0` 空零指标 |
| `D-12` | 长抄送头占 9 行、双空态与孤字换行、设置页落后原生体验 | **源码已修**：`MailContactHeader` 折叠、单空态收敛、设置页头与 `!dirty` 守卫 | `F1` 按 `Opt-01`/`Opt-06` 进一步降噪，`F3` 收敛 S3 设置质感，`F9` 彻底消除 `0` 值大卡与嵌套边框 |

### 1.3 注册表与源码现状核对

- **CSS 命名前缀对齐**：`scripts/lib/ui-registry.mjs` 已登记 `@heluo/forge-plugin-mail` 的 `cssPrefixes` 为 `['fmail-']`，与 `packages/forge-plugin-mail/src/ui/styles/*.css` 及 `src/client.ts` 实际前缀（`.fmail-root`、`.fmail-settings`、`.fmail-capsule`、`.fmail-quick-overlay-layer`、`.fmail-chat-card` 等）一致。
- **Z-Index 天花板对齐**：`scripts/lib/ui-registry.mjs` 已将 `@heluo/forge-plugin-mail` 的 `zIndexCeiling` 设为 `1200`，与 `packages/forge-plugin-mail/src/ui/styles/list-reader.css` 中 `AttachmentLightbox` 使用的 `var(--fui-z-lightbox, 1200)` 及 `@heluo/forge-ui` 的 `--fui-z-lightbox: 1200` 一致。

## 2. DSH 宿主边界与四表面分工

严禁将独立原生桌面端（`2044796599449471543`）的 `NSMenu` 系统托盘、独立全页设置窗（`Opt-12` 原生形态）或独立客户端 `1.x` `~/.zymail` 本地库接管（`Opt-13` 原生形态）直接搬入 `小原 Work`。全部邮件体验收敛至 DSH 宿主公开槽位构成的四大法定表面，对应 `CORP-DSH-DESIGN-043 §3` 的表面原型：

| 宿主表面 | DSH 注册槽位与组件 | 表面原型 | 承载职责与边界约束 |
| --- | --- | --- | --- |
| **[A] 对话轻量层** | `conversation.input.left`（`order: 25` `ComposerCapsule`）<br/>`shell.overlay`（`order: 80` `QuickOverlay`）<br/>`sidebar.panellist.trailing`（未读/需验证角标） | `S4` + `S6` | 替代独立桌面 `NSMenu` 托盘：胶囊 4 态（`需验证 / 同步中 / 未读 / 空闲`），`QuickOverlay` 3 段式（顶部指标与 `briefingHeadline`、元数据检索与列表、5 枚快捷提示卡 + 5 视图底坞）；Pin 固定时外层 `pointer-events: none` 不阻断宿主输入；`legacyConflict.detected === true` 时 fail-closed 退让 |
| **[B] 独立主工作区** | `sidebar.panellist`（`id: 'forge-mail'`, `order: 30`）<br/>`main`（`key: 'forge-mail'` `App.tsx`） | `S1` + 抽屉/模态 | 承载 4 大核心 Tab（`收发箱`、`今日聚焦`、`待办`、`知识与规则`）及非阻塞抽屉与模态（`Compose` 右侧写信抽屉、`BriefingDrawer` `520px` 双 Tab 抽屉、`GlobalSearchModal` `⇧⌘F`/`/`、`RecallModal` C3、`AttachmentLightbox`）；保留 DSH 全局快捷键 `Mod+K` 与 `Mod+B` 不被插件抢占 |
| **[C] 对话流原生卡片** | `conversation.chat.turnTail`（`order: 42` `MailAuthTurnCard`）<br/>7 枚 `tool.call.toolview`（`forge_mail_*`）<br/>DLP 交接确认卡（`handoffConfirm`） | `S5` | `MailChatCards.tsx` 承接对话内邮件检索、今日聚焦、读信上下文、晨报、待办、知识与认证引导的紧凑单列原生卡；7 个工具全部只读；向对话或外部流程交接草稿前须经 DLP 扫描并由人工点击确认 |
| **[D] 宿主设置/引导层** | `settings.section`（`id: 'forge-mail'`, `order: 58`）<br/>`settings.section.icon`<br/>`ConnectCard` | `S3` + `S6` | 收敛在 DSH S3 设置弹窗（`max-width: 720px`）内，不单开全页设置窗口；优先预设配置与连接诊断，白名单与规则深度管理通过「前往知识与规则」锚点跳转至 [B]；`ConnectCard` 与对话 `MailAuthTurnCard` 共享单一 `auth` 状态 |

## 3. 设计 Token 与视觉规范

### 3.1 `LIVE_DSW_TOKENS` 全量清单与废弃别名红线

插件 CSS 仅可引用 `packages/forge-ui/src/tokens.mjs` 中已核验的 **57 项** `LIVE_DSW_TOKENS` 与 `@heluo/forge-ui/src/tokens.css` 的 `--fui-*` 语义层，源码 CSS 严禁写入裸 `#hex`、`rgb()`/`rgba()` 字面量：

- **表面（8）**：`--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-bg-layer-3`、`--dsw-alias-bg-module-platform`、`--dsw-alias-bg-overlay`、`--dsw-alias-bg-mask-1`、`--dsw-alias-bg-skeleton`
- **边框与设置卡片（6）**：`--dsw-alias-border-l1`、`--dsw-alias-border-l2`、`--dsw-alias-border-l3`、`--dsw-alias-border-l4`、`--dsw-alias-settings-card-fill`、`--dsw-alias-settings-card-stroke`
- **文字、交互、状态与滚动条（14）**：`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-alias-label-tertiary`、`--dsw-alias-label-primary-foreground`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-state-business-primary`、`--dsw-alias-state-warn-primary`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-success-primary`、`--dsw-alias-state-idle-primary`、`--dsw-alias-button-primary-fill`、`--dsw-alias-button-primary-hover`、`--dsw-alias-button-floating-hover`、`--dsw-alias-scrollbar-bg-l2`
- **焦点、圆角与阴影（11）**：`--dsw-focus-ring-width`、`--dsw-focus-ring-color`、`--dsw-radius-xs`、`--dsw-radius-sm`、`--dsw-radius-md`、`--dsw-radius-lg`、`--dsw-radius-xl`、`--dsw-radius-panel`、`--dsw-elevation-panel`、`--dsw-elevation-prominent`、`--dsw-elevation-soft`
- **字体与动效（13）**：`--dsw-font-family`、`--dsw-font-base-strong-16`、`--dsw-font-s-14`、`--dsw-font-s-strong-14`、`--dsw-font-xs-13`、`--dsw-font-xs-strong-13`、`--dsw-font-xxs-12`、`--dsw-font-xxs-strong-12`、`--dsw-font-xxxs-11`、`--dsw-font-xxxs-strong-11`、`--dsw-font-m-18`、`--ds-ease-in-out`、`--ds-font-family-code`
- **宿主安全区与滚动条（5）**：`--dsh-frame-top-clearance`、`--dsh-frame-leading-clearance`、`--dsh-frame-overlay-top`、`--dsh-windows-titlebar-height`、`--dsh-scrollbar-thumb`

**封禁与纠偏**：
- 严禁使用 `DEPRECATED_DSW_TOKENS`（`--dsw-bg-base`、`--dsw-bg-surface`、`--dsw-bg-elevated`、`--dsw-text-primary`、`--dsw-text-secondary`、`--dsw-border-default`、`--dsw-accent`、`--dsw-accent-primary`、`--dsw-status-warn-bg`、`--dsw-alias-state-warning-primary`、`--dsw-alias-brand-primary`、`--dsw-font-xxs-11`）及不存在的别名（`--dsw-alias-bg-hover`、`--dsw-alias-bg-selected`、`--dsw-alias-text-*`、`--dsh-frame-left-clearance`、`--dsh-frame-right-clearance`、`--fui-surface-s1` 至 `--fui-surface-s6`，其中 `S1`–`S6` 为 `CORP-DSH-DESIGN-043 §3` 的载体原型编号而非 CSS 变量名）。
- `--fmail-overlay` 必须固定绑定 `var(--dsw-alias-bg-layer-2)`（禁止 `--dsw-alias-bg-overlay` 误用）；深色浮层阴影严禁使用 `--dsw-alias-border-l4`（防白晕）。

### 3.2 `DSH_LIGHT_PALETTE` 与 `DSH_DARK_PALETTE` 双主题真值表

| 宿主 Token | Light（`[data-theme="light"]`） | Dark（`[data-theme="dark"]`） | 语义用途 |
| --- | --- | --- | --- |
| `--dsw-alias-bg-base` | `#FFFFFF` | `#151517` | 插件主工作区底色 |
| `--dsw-alias-bg-layer-1` | `#FFFFFF` | `#232324` | 阅读画布、表单与主内容表面 |
| `--dsw-alias-bg-layer-2` | `#FFFFFF` | `#2C2C2E` | `--fmail-overlay`、抽屉与 `QuickOverlay` 表面 |
| `--dsw-alias-bg-layer-3` | `#FFFFFF` | `#343437` | 浮层内嵌二级表面 |
| `--dsw-alias-bg-module-platform` | `#F5F6F8` | `#1B1B1C` | 宿主侧栏与模块平台底色 |
| `--dsw-alias-bg-skeleton` | `#EAECF0` | `#38383C` | 骨架屏占位条 |
| `--dsw-alias-bg-mask-1` | `rgba(0, 0, 0, 0.24)` | `rgba(0, 0, 0, 0.5)` | 模态/抽屉遮罩及阴影混合基色 |
| `--dsw-alias-label-primary` | `#0F1115` | `#F9FAFB` | 主标题、正文与发件人 |
| `--dsw-alias-label-secondary` | `#61666B` | `#CFD3D6` | 次级摘要与次要按钮文字 |
| `--dsw-alias-label-tertiary` | `#81858C` | `#ADB2B8` | 时间戳与弱元数据 |
| `--dsw-alias-label-primary-foreground` | `#FFFFFF` | `#0F1115` | 主填充按钮反白/反黑文字 |
| `--dsw-alias-state-business-primary` | `#4176E6` | `#679EFE` | 业务蓝主色、未读点、选中态 |
| `--dsw-alias-state-warn-primary` | `#F59E0B` | `#F59E0B` | 重要警示、容量预警、会话到期 |
| `--dsw-alias-state-error-primary` | `#EC1313` | `#F25A5A` | 紧急语义、逾期、C3 危险操作 |
| `--dsw-alias-state-success-primary` | `#22C55E` | `#22C55E` | 已连通、校验通过、Diff 新增 |
| `--dsw-alias-button-primary-fill` | `#0F1115` | `#F9FAFB` | 宿主原生主按钮填充 |

### 3.3 `--fui-*` 公共层、`--fmail-*` 扩展派生 Token 与平台安全区

- **`--fui-*` 语义层（`packages/forge-ui/src/tokens.css`）**：消费 `--fui-surface-{base,recessed,subtle,card,hover,active,elevated,skeleton}`、`--fui-ink-{primary,secondary,tertiary,muted,on-primary}`、`--fui-ink/tint/border-{accent,success,warn,danger}`（混入 `--dsw-alias-label-primary` 以保障 Light/Dark 下均达到 WCAG AA `>= 4.5:1`）、`--fui-hairline`（高 DPI `0.5px`，`max-resolution: 1.5dppx` 回退 `1px`）及 `--fui-z-*` 层级表。
- **新增公共语义扩展 Token（`--fmail-*`，源码 CSS 统一经 `var(--dsw-*)` + `color-mix()` 派生）**：

| Token | CSS 派生定义 | 用途与对应画面 |
| --- | --- | --- |
| `--fmail-overlay` | `var(--dsw-alias-bg-layer-2)` | 浮层、侧滑抽屉、`QuickOverlay` 背景（防灰白倒置） |
| `--fmail-priority-p0` | `var(--dsw-alias-state-error-primary)` | `3px` 紧急语义边条与紧急边框（`F1`/`F9`） |
| `--fmail-priority-p1` | `var(--dsw-alias-state-warn-primary)` | `3px` 重要语义边条与提示边框（`F1`/`F9`） |
| `--fmail-priority-p2` | `transparent` | 普通邮件无左侧彩条，保持列表低噪（`F1`/`F9`） |
| `--fmail-focus-rail` | `color-mix(in srgb, var(--dsw-alias-label-primary) 2.5%, var(--dsw-alias-bg-base))` | `今日聚焦` 左侧清单微凹陷表面（`F9`） |
| `--fmail-capacity-ok` | `var(--dsw-alias-state-business-primary)` | `规划今天` `N/5` 健康容量进度条（`F10`） |
| `--fmail-capacity-warn` | `var(--dsw-alias-state-warn-primary)` | `规划今天` `N/5` 满载/超额警示进度条（`F10`） |
| `--fmail-diff-add-bg` | `color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent)` | `KnowledgeHistory` 新增语义行底色（`F13`） |
| `--fmail-diff-del-bg` | `color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)` | `KnowledgeHistory` 删除语义行底色（`F13`） |
| `--fmail-paper-surface` | `var(--dsw-alias-bg-layer-1)`（沙箱 iframe：Light `#ffffff` / Dark `#232324`） | 阅读器安全正文纸面与 `data-fmail-paper` 切换（`F1`/`F4`） |
| `--fmail-paper-ink` | `var(--dsw-alias-label-primary)`（沙箱 iframe：Light `#0f1115` / Dark `#f3f4f6`） | 阅读器安全正文主文字（`F1`/`F4`） |
| `--fmail-token-chip-bg` | `color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-1))` | `GlobalSearch` 结构化筛选 Token 胶囊（`F12`） |
| `--fmail-floating-island-bg` | `color-mix(in srgb, var(--dsw-alias-bg-layer-2) 94%, transparent)` + `var(--dsw-elevation-prominent)` | 列表底部悬浮多选操作岛（`F1`） |

- **排版与几何红线（`CORP-DSH-DESIGN-036`）**：全 UI 字重封顶 `font-weight <= 500`（正文 `400`，标题/强调 `500`）；胶囊与圆形组件使用 `corner-shape: round`；数字、时间、`N/5` 容量与倒计时启用 `font-variant-numeric: tabular-nums`；Windows 无边框顶栏消费 `--dsh-windows-titlebar-height` 与 `--dsh-frame-top-clearance`，预留右侧 **`138px`** 窗控按钮安全区及至少 **`48px`** 连续拖拽热区；`<= 920px` 触发单栏钻取并显式展示 `.fmail-back-btn`。

## 4. Opt-01 至 Opt-19 逐项差距分析与 Stitch 落位矩阵

目标 Stitch 画布 `2902248921727723040` 以 **R0 基线与规范（`y=0`）** + **R1–R4 目标交付屏 `F1`–`F15`（`1280×884`）** 完整承接 `Opt-01`–`Opt-19` 与 DSH 独有对话流卡片；画布内各节点横向与纵向均保留安全间距、零重叠。

| 画布节点 / 屏号 | Stitch 节点 ID / 文件路径 | 坐标与尺寸 | 映射模块 | DSH 宿主适配结论与差距收敛要点 |
| --- | --- | --- | --- | --- |
| **`DESIGN.md`** | `node_14960827314435197519`<br/>`DESIGN.md` | `(0,0)` `960×542` | 全域设计宪章 | 覆盖 Stage 1–4 四大表面、57 项 `LIVE_DSW_TOKENS`、`--fui-*`、`--fmail-*`、双主题真值、z-index 对账与合成语料字典 |
| **`01`（基线）** | `node_8911068867057469856`<br/>`screens/01-current-workspace.html` | `(1060,0)` `1280×1024` | 历史基线 | 保留早期 Stage 1 主工作台基线对比参照 |
| **`02`（基线）** | `node_14612983192856209596`<br/>`screens/02-current-compose-settings.html` | `(2440,0)` `1280×1024` | 历史基线 | 保留早期 Stage 1 写信与设置基线对比参照 |
| **`03`（实测基线）** | `node_14507314403926098264`<br/>`screens/03-live-baseline-stage1-4/LiveBaselineStage14.html` | `(3820,0)` `1280×1024` | 实机 `v0.3.2` 现状 | 还原实机主工作台、今日聚焦 `0` 值大卡、待办、知识与 `QuickOverlay` 7 类待优化断点标注 |
| **规划文档** | `node_2961647878871812158`<br/>`docs/dsh-mail-full-optimization-plan.md` | `(5520,0)` `960×720` | 全量索引 | 画布全屏映射与阶段路线索引（配套文件 `briefs/dsh-mail-full-optimization-brief.md`） |
| **`F1`** (`F1 定稿 · 收发箱双栏工作台、线程折叠与悬浮多选岛`) | `node_11728664196294527518`<br/>`screens/04-opt-stage1-b/WorkspaceOptB.html` | `(0,1224)` `1280×884` | `Opt-01` + `Opt-06` | [B] 顶栏 4 Tab；列表收敛为单行 `40px` hairline 子导航 + 漏斗筛选；首字母头像 + `3px` 语义条；线程时间线折叠（保留最新 2 封）与内联快回条；底部悬浮多选岛（`⌘A` 本页全选/批量已读未读）与单行 `36px` 分页 |
| **`F2`** (`F2 定稿 · 非阻塞写信抽屉（斜杠模板/附件/等待回复）与 C3 发送闭环`) | `node_9717499594367700794`<br/>`screens/05-opt-stage1-compose/ComposeSafety.html` | `(1380,1224)` `1280×884` | `Opt-07` + `Opt-08` + `Opt-16` | [B] 右侧非阻塞抽屉，支持 `/` 快捷模板与变量、25 MB 附件拖拽与大小提示、HTML 签名、`等待回复` 承诺联动、`⌘Enter` 仅保存草稿、不可绕过的 C3 `SendGate` 与 `4.5s` 撤销窗 |
| **`F3`** (`F3 定稿 · forge-iam 连通引导、D-05 冲突治理与 S3 设置分区`) | `node_10075287185294663044`<br/>`screens/06-opt-stage1-settings/OnboardingSettings.html` | `(2760,1224)` `1280×884` | `Opt-12` (S3) + `Opt-13` | [D] 收敛于 DSH S3 设置弹窗（`order: 58`, `max-width: 720px`），不照搬全页设置；预设优先、可折叠诊断、跳转 `知识与规则`；`ConnectCard` 5 态与 `D-05` 旧扩展停用指引（排除独立端 `1.x` 数据迁移） |
| **`F4`** (`F4 定稿 · 深色模式、Windows 标题栏避让、窄屏与 4 象限故障降级`) | `node_2795870508991558018`<br/>`screens/09-final-states-dark-responsive/StatesDarkResponsive.html` | `(4140,1224)` `1280×884` | `Opt-19` | [B]/[D] Dark 真值主题对照、Windows `138px` 窗控/`>=48px` 拖拽安全区、`<= 920px` 单栏退化、1x DPI hairline 回退与 4 象限（异常 / 解耦空今日 / 会话过期只读缓存 / 骨架态） |
| **`F5`** (`F5 定稿 · 对话胶囊与 3 段式 QuickOverlay 高信噪优化`) | `node_9181515816321787313`<br/>`screens/07-opt-stage15-a/ChatOverlayOptA.html` | `(0,2448)` `1280×884` | `Opt-02`（DSH 化） | [A] 用 `ComposerCapsule` + 3 段式 `QuickOverlay` 替代系统托盘；隐藏 `0` 值计数、保障列表 `>= 5` 行可视、补齐 SVG 纸夹附件图标、紧凑两行提示芯片 + 5 入口底坞；严禁抢占 `Mod+K` |
| **`F6`** (`F6 定稿 · 浮窗 Pin 穿透侧贴（S/M/L 密度）与胶囊 4 态同步`) | `node_16607920747118420032`<br/>`screens/08-opt-stage15-b/ChatOverlayOptB.html` | `(1380,2448)` `1280×884` | `Opt-02`（多窗协同） | [A] Pin 右侧穿透停靠（`pointer-events: none` 外壳）、S/M/L 高度预算（`>= 680` / `520–679` / `< 520`）、胶囊 4 态同步与 `sidebar.panellist.trailing` 角标联动 |
| **`F7`** (`F7 定稿 · SVG 图标体系、微交互规范与 UnifiedBannerSlot 通知`) | `node_9116173908949612253`<br/>`screens/10-final-v2-icons-dsh-micro/IconsDshMicro.html` | `(2760,2448)` `1280×884` | `Opt-15`（Banner/Toast） | [B] `16×16` 线性 SVG 图标库、Spot 空态插画、`UnifiedBannerSlot`（单条展示 + `+N` 队列仲裁）、Sync/Undo Toast 与动画降级规范 |
| **`F8`** (`F8 定稿 · 对话流 S5 原生卡片（Auth 引导、7 枚 ToolView 与 DLP 交接）`) | `node_12786705606974134700`<br/>`screens/11-opt-chat-cards/ChatNativeCards.html` | `(4140,2448)` 画布框 `1280×1024`（HTML 视口 `1280×884`） | DSH 独有 S5 卡片 | [C] `MailAuthTurnCard`（`order: 42`）、7 枚只读 `tool.call.toolview` 卡片（`status`/`today`/`search`/`read_context`/`briefing`/`todos`/`knowledge`）与 DLP `handoffConfirm` 交接确认卡 |
| **`F9`** (`F9 定稿 · 今日聚焦高信噪驾驶舱与 TodayWorkDetail 闭环`) | `node_16741602621710355212`<br/>`screens/12-opt-today-cockpit/TodayCockpit.html` | `(0,3672)` `1280×884` | `Opt-03` + `Opt-05` | [B] 消除 `0` 值大卡与套娃边框；左清单 + 右 `TodayWorkDetail` 驾驶舱、`今天 / 等待中 / 持续跟踪` 3 态、`3px` 紧急/重要条、外发承诺回执、`推迟 ▾` 与可撤销完成反馈 |
| **`F10`** (`F10 定稿 · 晨报重点与「规划今天」抽屉（N/5 容量闭环）`) | `node_4063716803100338742`<br/>`screens/13-opt-briefing-planning/BriefingPlanningDrawer.html` | `(1380,3672)` `1280×884` | `Opt-04` + `Opt-14` | [B] `520px` 抽屉 `晨报重点 \| 规划今天` 双 Tab、`今日已承载 N/5` 算术拆分、重要风险线索提权与跨邮件关联、`DailyScheduleGuide`（受 `M0-B` 探针门控） |
| **`F11`** (`F11 定稿 · 待办与外发跟进工作台（时间域分组与依据抽屉）`) | `node_17499086619044349229`<br/>`screens/14-opt-todos-commitments/TodosCommitmentsWorkbench.html` | `(2760,3672)` `1280×884` | `Opt-09` + `Opt-15`（`LinkedActions`） | [B] `已逾期 / 今日到期 / 后续跟进` 时间域分组、外发派单跟进、`+ 加入今天`、右侧 `原邮件依据` 滑出抽屉与 `LinkedActionsDialog`（守住普通 `已处理` 1 次点击直达完成不强弹） |
| **`F12`** (`F12 定稿 · 全局检索（⇧⌘F）结构化 Token 栏与分栏预览`) | `node_7589394410588431480`<br/>`screens/15-opt-global-search/GlobalSearchTokenBar.html` | `(4140,3672)` `1280×884` | `Opt-11` | [B] `⇧⌘F` / `/` 模态（不劫持 `Mod+K`）：`from:` / `priority:` / `has:attachment` Token 芯片、邮件/待办/知识三域结果、纯文本高亮与右侧即时正文预览（禁用技术底层检索词） |
| **`F13`** (`F13 定稿 · 知识工作台三栏架构、版本 Diff 与文本溯源抽屉`) | `node_15771629321240424637`<br/>`screens/16-opt-knowledge-hub/KnowledgeThreePane.html` | `(0,4756)` `1280×884` | `Opt-10` + `Opt-17`（知识） | [B] 左分类 + 中清单 + 右 Markdown 编辑/阅读、`draft -> confirmed -> archived` 生命周期门禁、`KnowledgeHistory` 行级语义对比与只读 `KnowledgeSourceDrawer` 溯源 |
| **`F14`** (`F14 定稿 · 优先级规则拖拽重算（保护手动判级）与办公模板预览`) | `node_2781744501069185959`<br/>`screens/17-opt-rules-templates/RulesTemplatesGovernance.html` | `(1380,4756)` `1280×884` | `Opt-18` | [B]/[D] 规则拖拽排序、重算试算影响计数、`保留用户手动判级，绝不覆盖` 红线徽章、`TemplatesPanel` 占位符实时预览与 S3 受保护发件人/信任图源同步 |
| **`F15`** (`F15 定稿 · 附件安全预览（Lightbox/代理）、缓存边界与发信后撤回对账`) | `node_3768689610103084085`<br/>`screens/18-opt-attachments-recall/AttachmentsRecallReconcile.html` | `(2760,4756)` `1280×884` | `Opt-16` + `Opt-17`（附件） | [B] `AttachmentLightbox`（图片/PDF/2 MB 文本截断、25 MB 上限、禁 SVG/HTML 内联预览与 MIME 校验）、外链图代理、`#1408` 受控缓存清理、`RecallModal` C3 与 `sent_unknown`/`recall_unverified` 对账 |

## 5. 分阶段优化交互与异常降级规格

### 5.1 全局状态迁移与队列仲裁

1. **`UnifiedBannerSlot` `+N` 仲裁（`F7`）**：同一工作区顶部至多呈现 **1 条** 全局横幅，其余按优先级折叠为 `+N` 队列切换：`P1 阻断/认证（IAM 失效、会话过期） > P2 失败（同步/发送/策略异常） > P3 降级（离线只读、OAB 不可用、M0-B 调度未支持） > P4 轻提示（旧版冲突可收起提示）`。
2. **普通完成 1 步直达不变量（`F1` / `F9` / `F11`）**：点击普通邮件的「已处理」或普通待办的「完成」，必须在 **1 次点击**内原地完成状态切换并弹出带「撤销」的轻 Toast；`LinkedActionsDialog` 仅在用户显式点击关联操作入口或待办存在显式确认挂钩时打开，绝不阻断常规「已处理」主路径。
3. **连接状态与 4 象限降级（`F3` / `F4`）**：
   - `auth.state !== 'connected'` 时优先呈现引导或内联重验条，不以空白列表冒充未连接；
   - **象限 2（解耦空今日）**：当「今日聚焦」必办已清空时，展示 `今日必办已清空` 与辅助引导 `待阅 N 封 · 待办池 M 件 → 去规划`，严禁出现自相矛盾的「今日已清空（待办 7）」表述；
   - **象限 3（会话过期只读降级）**：当 `forge-iam` 仍有效而 Coremail 会话过期时，顶部展示 `Coremail 会话已过期` + 「重新验证」动作，并显式提示 `本地缓存仍可只读浏览`（禁用发送、撤回、同步与写状态修改，严禁跳过 `forge-iam`）。

### 5.2 容量核算、安全预览、缓存与未知态对账

| 领域机制 | 精确规则与公式 | 可验证验收判据 |
| --- | --- | --- |
| **`N/5` 今日容量核算（`F9` / `F10`）** | `今日已承载 = 已逾期待办 + 今日截止待办 + 计划于今天/持续跟进排期项`（建议健康上限 `5` 项）；`0–4` 使用 `--fmail-capacity-ok`，`>= 5` 切换 `--fmail-capacity-warn` 并展示满载/超额提醒（允许用户知情规划，不强锁死） | 在 `BriefingDrawer` 规划池点击 `+ 加入今天` 时，`N/5` 计数与进度条颜色实时精确同步，且与 `TodayWorkbench`「今日与逾期待办」算数一致 |
| **附件安全预览与下载上限（`F15`）** | 沿用 `attachment-preview.mjs` 单一权威：`MAX_ATTACHMENT_DOWNLOAD_BYTES = 2 GB`、`MAX_MEDIA_PREVIEW_BYTES = 100 MB`、`MAX_OFFICE_PREVIEW_BYTES = 25 MB`、`MAX_STRUCTURED_TEXT_PREVIEW_BYTES = 5 MB`、`MAX_TEXT_PREVIEW_BYTES = 2 MB`（超 `2 MB` 文本截断并提示受控下载）；`FORBIDDEN_PREVIEW_MIMES` 明确封禁 `image/svg+xml`、`text/html`、`application/xhtml+xml` 内联预览；魔数嗅探或 `Content-Type` 不一致一律 fail-closed | 传入超限文件（如 `26 MB` Office 文档、`2.5 MB` 文本）、`image/svg+xml` 或 `text/html` 附件时，预览入口禁用或安全截断并显示明确原因，零 HTML/SVG 脚本可执行路径 |
| **受控本地缓存与断连清理（`#1408` / `F15`）** | 仓库已离线落地 `mail_attachment_cache` 与 `<profileDir>/mail-attachments/acc_<accountHash>/` 主进程流式落盘（退役 `kind: 'binary'` 全量 `base64` 缓冲），严格限定于插件受控缓存目录并受单文件/单账号 LRU 配额约束；账号断开连接或用户主动执行本地清理时，弹窗确认后按逆拓扑顺序清除受控缓存与临时文件 | 断连或触发缓存清理后，受控缓存目录残留文件数与临时索引均归零，且不残留未授权路径引用 |
| **`sent_unknown` 与 `recall_unverified` 保守对账（`F2` / `F15`）** | 发信/撤回请求在超时或结果不明时落为 `sent_unknown` / `recall_unverified`，**严禁**后台自动重试或直接改判失败；仅在用户主动点击「核对状态」时发起单次有界只读查询，无强证据时继续保留待核验并引导二次确认人工处置 | 模拟网络超时后作业停留在 `sent_unknown` / `recall_unverified`；再次触发自动流程不会发出重复投递/重复撤回请求 |
| **规则重算与手动判级保护（`F14`）** | 历史规则重算前必须先执行 Dry-Run 试算并展示受影响邮件数，单事务应用时无条件跳过所有 `manual_override = 1` 与 `spam_state !== 'clean'` 邮件；UI 显式常驻「保留用户手动判级，绝不覆盖」护栏徽章 | 构造含手工判级邮件与 `spam`/`unknown` 邮件的样本集，应用规则重算后手工判级与非 `clean` 邮件均保持原判级不变 |
| **`M0-B` 宿主能力门控（`F10`）** | 定时晨报调度卡片（`DailyScheduleGuide`）与主对话推送开关严格受 `M0-B` 探针能力位控制；能力未就绪时卡片显示诚实「当前宿主版本暂不支持自动定时，可随时手动生成」降级态 | 当能力位为不可用时，不渲染虚假成功保存状态，也不回退外部定时脚本 |

## 6. 安全、隐私、品牌与开箱即用红线

1. **`forge-iam` 强制鉴权**：全部 Host API、面板状态、S5 对话卡与 7 枚只读工具逐请求校验当前已就绪 `forge-iam` 会话；`forge-iam` 缺失、停用或未就绪时 fail-closed 拒绝，严禁通过缓存、开关或本地历史绕过。
2. **不可绕过的人工 UI 审批门禁**：发信确认（`SendGate` C3）、发后撤回（`RecallModal` C3）与敏感交接（`handoffConfirm`）必须由用户在受保护插件 UI 中显式确认；`⌘Enter / Ctrl+Enter` 仅保存本地草稿；Agent 只能检索、分析与起草预填，严禁自动发信、自动撤回或静默改写收发状态。
3. **DLP 失败关闭与垃圾邮件隔离**：发送前必经 `ctx.policy.scanContent` fail-closed 扫描（`invalid` / `unavailable` / `hard` / `skipped` 一律阻断）；`Today`、`Briefing`、`Todos`、`Knowledge`、`GlobalSearch`、对话摘要与附件预览/下载入口仅处理 `spam_state === 'clean'` 邮件。
4. **内置默认启用开箱即用红线（`CORP-DSH-ARCH-011 §3`）**：正式 `vX.Y.Z` 默认启用的功能必须满足安装与认证后即开即用且 UI 零困扰（无无意义 `0` 值大卡、无假配置项、无未捕获错误条）；未达标前保持按配置禁用策略。
5. **品牌称谓与禁用术语**：
   - 产品与宿主称谓统一使用 **「小原 Work / XiaoYuan Work」**（中英之间固定 1 个半角空格且 `Work` 首字母大写），邮件能力统一使用 **「小原邮件 / 小原 Mail」**（严禁漏写半角空格、小写首字母或使用历史替代品牌名及根 README 专用称谓，亦不在面向员工界面暴露仓库标识 `HeLuoForge` / `Zy-Mail`）。
   - UI 界面、徽章与提示语严禁暴露 `P0` / `P1` / `P2`（统一展示 `紧急` / `重要` / `普通`）、`FTS5`、`SID`、`triage_version`、`LIKE 回退`、`修订 1`、`OIDC`、`MAIL_NOT_BOUND`。
6. **脱敏与统一合成语料字典**：所有文档示例与 Stitch 画面严禁出现真实员工姓名、真实邮箱、真实主题正文、凭据、内网主机/IP 或本机路径；合成角色统一采用 `corp.example`（内部员工与公共邮箱）、`partner.example`（外部协作方）与 `vendor.example`（供应商）三类 `.example` 占位域名，完整合成角色与示例字典见 Stitch 项目 `2902248921727723040` 的 `DESIGN.md`。

## 7. 待实现与验收清单

| 类别 | 事项 | 当前状态 | 后续门禁 / 验收要求 |
| --- | --- | --- | --- |
| **设计文档与 Stitch 基线** | Stitch `2902248921727723040`（`DESIGN.md`、`docs/dsh-mail-full-optimization-plan.md`、`01`–`03`、`F1`–`F15` 共 20 个画布节点）与 `CORP-DSH-DESIGN-046`、`CORP-DSH-DESIGN-040`、`docs/design/README.md` 同步沉淀 | **已完成全量设计沉淀** | 仓库文档检查（`check-docs`、`check-repo`、`check-docs-lane-guard`、`check-skills`、`dsh-version`、`check-resident-context`、`check-pr-local`）全部通过 |
| **待实现代码 PR：UI/UX 深化** | 按 `F1`–`F15` 迭代 `@heluo/forge-plugin-mail` 前端视图：`收发箱` 单行 `40px` 子导航与悬浮多选岛、`今日聚焦` 去 `0` 值大卡与左右驾驶舱、`BriefingDrawer` 双 Tab 与 `N/5` 算术、`Todos` 时间域与依据抽屉、`Knowledge` 三栏/Diff/溯源、`Rules` 拖拽与手动判级护栏、`GlobalSearch` Token 栏、`QuickOverlay` 防挤压与纸夹 SVG | **待后续代码 PR 实施**（本轮零业务代码改动） | 每个实现 PR 须通过 `pnpm --filter @heluo/forge-plugin-mail check && pnpm --filter @heluo/forge-plugin-mail test` 与 `@heluo/forge-ui/testing` 8 项守卫 |
| **待实机与企业联调验收** | ① 跨宿主（含独立 DSH 宿主）`D-05` 旧版 `dsh-mail` 胶囊冲突实机收口；② `M0-B` 宿主定时/推送/通知/`ctx.llm` 探针在锁定基线下的复测；③ 真实企业 IAM + Coremail M2 联调，以及桌面端流式下载/原生文件动作与上传代理（`#1408` 已离线实现、退役 `kind: 'binary'`）重建 `.app` 与企业实机验收；④ 真实桌面宿主亮暗双主题与 S5 对话卡片目视验收 | **待实机与企业联调** | 全部实机与企业联调项通过后，再依据 `CORP-DSH-ARCH-011 §3` 评估是否解除 `disabledExtensions` 默认禁用 |
