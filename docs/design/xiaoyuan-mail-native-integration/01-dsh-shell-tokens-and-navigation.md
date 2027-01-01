# 模块 1：DSH 宿主外壳融合、Design Tokens 与导航（Stage 1）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040A |
| 文档名称 | 模块 1：DSH 宿主外壳融合、Design Tokens 与导航（Stage 1） |
| 版本 | V2.3.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-28 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 已实现并交付 `@heluo/forge-plugin-mail`（在 `alpha` 分支 `deploy/build.json` 默认启用）；采用 `@heluo/forge-ui` 与 **`61` 项 `LIVE_DSW_TOKENS`**（`tokens.mjs` 边框极性 `l1..l4` 与实机 DSH `0.4.0-rc.2` `app.asar` 对齐）；正式 `vX.Y.Z` 验收门禁见[实现与验证记录](../verification/forge-plugin-mail.md)。 |
| 模块状态 | `alpha` 默认启用（正式 `vX.Y.Z` 待企业实机验收） |

> **编制依据**：主设计[小原邮件（Zy-Mail）DSH 原生集成与重构规划方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[小原 Work UI 设计规范](../ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）及 `@heluo/forge-plugin-skills-manager` 前端构建范式。Stage 1 实施合同与验收唯一权威见[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）。

## 1. 范围、前端工程形态与硬约束

- **单一原生面板与真实槽位**：Stage 1 只挂载一个原生邮件面板，严格使用锁定 `.dsh-version` 中已核验的公开槽位：`sidebar.panellist`（`id: forge-mail`，`order: 30`）、keyed `main`（`key: forge-mail`）、`settings.section`（`id: forge-mail`，固定 `order: 58`，位于 `xiaoyuan: 55` 与 `devops: 60` 之间），以及可选槽位 `sidebar.panellist.trailing`、`settings.section.icon`。`shell.overlay` 仅保留为可选短暂提示槽位，不承载持久工作区。
- **前端工程形态（原生运行态 + 多文件开发态 + 单文件打包态）**：
  - **运行态**：标准原生 DSH 插件，零主面板 iframe（仅阅读区不可信邮件 HTML 使用 `srcdoc` 沙箱 iframe），直接共享宿主 React（`external: true`）、`--dsw-*` 语义 Token、IAM、焦点与快捷键体系。
  - **开发态**：采用多文件 React + TSX + CSS 模块化源码（`src/client.ts`、`src/ui/*.tsx`、`src/ui/styles/*.css`），`tsconfig.json` 与 `esbuild` 直接复用 `@heluo/forge-ui/jsx-runtime`（不维护单独的 `src/client-jsx-runtime.ts`），并提供独立开发预览台（`dev/preview.html` + `dev/mock-host.ts`，严格排除在发布包之外）。
  - **构建态**：经 `scripts/build.mjs` 调用 `esbuild`（`loader: { '.css': 'text' }`，注入带 `data-plugin-css="@heluo/forge-plugin-mail/client.css"` 标记的单实例 `<style>`，插件 teardown 时移除）确定性打包为 `lib/client.js`，并由 `scripts/check-generated.mjs`（SHA-256）、`tsc --noEmit` 与跨文件导入图/符号所有权静态守卫闭环校验。
- **零修改宿主源码**：插件不扫描或改写宿主 DOM，不调用 `history.replaceState`，不注册常驻宿主级全局快捷键。面板退出或卸载时，组件立即清理在途查询、模态、事件监听与定时器。
- **样式与容器隔离**：全部样式选择器以 `.fmail-root` 或独立浮层根作用域隔离，类名使用 `.fmail-*`，全部 8 个 `src/ui/styles/*.css` 已纳入 `scripts/lib/ui-registry.mjs` 天花板审计。颜色全量映射宿主 `--dsw-*`（61 项 `LIVE_DSW_TOKENS`）与 `--fui-*` 语义 Token，禁止裸写 Hex/`rgb()`/`rgba()`。图标统一使用 `16×16` 线性 SVG，禁用功能性 Emoji。`prefers-reduced-motion: reduce` 规则作用于 `.fmail-root *`。
- **语言与数据边界**：面向用户的文案统一使用中文，不暴露包名、协议细节或内部错误码。Client 只调用[模块 8 §5](08-v1-implementation-contract.md#5-stage-1-host-apictxwebserver-下相对前缀-mailv1) 定义的路由，不计算权威摘要或安全裁决。

## 2. 真实槽位与装配

| 槽位 | 注册方式 | Stage 1 用途 | 禁止行为 |
| --- | --- | --- | --- |
| `sidebar.panellist` | 经宿主公开槽位契约注册列表项 | 展示邮件入口及未读/同步状态（未读不可用时显示未知，不伪造 `0`） | 自建侧栏、彩色圆角品牌图标、实心字符图标 |
| `main`（keyed） | `key: forge-mail`、`panelId: forge-mail`；经 `ctx.inject(['layout'])` 公开切换 | 渲染 `<MailWorkspace/>`（列表 + 阅读区，以及面板内悬浮/全屏写信与发送状态） | 虚构 `main.workspace`、改写宿主 URL、非激活态响应快捷键 |
| `settings.section` | 固定 `order: 58`，单列卡片 `max-width: 720px` | 配置同步间隔、OAB 刷新间隔、发送撤销窗口、显式联系人绑定与受保护收件人名单；不提供 DLP 关闭开关 | 虚构 `settings.sections`、静默覆盖已有设置项、渲染无后端支撑的假控件 |
| `sidebar.panellist.trailing` / `settings.section.icon`（可选） | 宿主公开注入；不可用时平滑降级 | 显示未读徽标或线性图标 | 因可选槽位缺失导致主面板加载失败 |
| `shell.overlay`（可选） | 仅在宿主确认支持时用于短暂提示 | Stage 1 可不启用 | 承载工作区、设置页或写信主体 |

必需槽位注册失败时，Host 在 `apply` 阶段显式报错并隔离故障，不拖垮其他插件。

### 2.1 Stage 1.5 对话轻交互槽位与快捷键契约（引用 CORP-DSH-PLAN-051）

配合[`dsh-mail` 插件整合吸收与全局统筹规划方案](../../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`），Stage 1.5 在严格服从冷启动 `/mail/v1/availability`（`visible === true && reachable === true`）fail-closed 零挂载门禁的前提下，增量挂载两个可选对话轻交互槽位，并与主面板、设置页共用单一 `MailSharedStore`：

- **`conversation.input.left`（`order: 25`，可选）**：挂载 `ComposerCapsule`，承载未读/草稿微感知徽标与状态点；样式采用 `.fmail-capsule` 作用域与宿主 `--dsw-*` 语义 Token（禁止裸色值与内联样式）；`⌘+点击` / `Ctrl+点击` 或直达图标经可选注入的 `layout.selectPanel('forge-mail')` 切换至主面板（宿主未提供 `layout` 时降级为轻提示引导点击侧栏入口）。
- **`shell.overlay`（`order: 80`，可选）**：挂载 Stage 1.5 轻版 `QuickOverlay`（不含 Stage 2–4 假按钮与主对话 Prompt 注入）；样式归属 `src/ui/styles/capsule-overlay.css` 并加入 `src/client.ts` 的 `injectMailStyles()` 拼接数组；Pin 穿透固定态外层容器强制设置 `pointer-events: none`（仅浮窗卡片主体 `pointer-events: auto`），确保不阻断宿主聊天输入；遵循三级视口高度密度断点：`normal`（`>= 680px`，Top 8）、`compact`（`520px–679px`，Top 5）、`minimal`（`< 520px`，Top 3）。
- **展开态作用域快捷键与宿主/OS 冲突避让**：延续本模块“不注册常驻宿主级全局快捷键”的硬约束——不设常驻全局热键呼出浮窗，仅在 `QuickOverlay` 处于展开态时动态绑定 `keydown` 捕获监听，关闭浮窗或 `legacyConflict.detected === true` 时立即注销；焦点位于宿主聊天输入框等可编辑元素且不在浮窗内时完全放行，严禁劫持宿主 `⌘K` / `Ctrl+K`，且所有按键处理前严格检查 `event.isComposing || event.keyCode === 229` 防 IME 误触：
  - `Esc`：按“清空检索词 → 折叠展开项 → 关闭浮窗”顺序逐层收口（Pin 态且焦点/悬停在浮窗外且无检索/展开时放行）；
  - `⌘F` / `Ctrl+F` 或 `/`（仅浮窗展开且非编辑态）：聚焦浮窗内元数据检索框；
  - `↑` / `↓`：在当前可见焦点邮件列表间移动选中项；`Enter`：定位并跳转至 `forge-mail` 主面板打开选中邮件；
  - `P`：切换 Pin 穿透固定；`R`：手动刷新摘要；`Tab` / `Shift+Tab`：非 Pin 态（或焦点位于浮窗内）执行浮窗焦点圈定。
  - （注：数字键 `1`–`5` 快捷指令卡与底部 Dock 视图切换热键属于 Stage 3–4，Stage 1.5 严禁注册。）
- **运行期旧版冲突全量退让**：当 `GET /mail/v1/bootstrap` 返回 `legacyConflict.detected === true` 时，`ComposerCapsule` 与 `QuickOverlay` 均返回 `null`、立即注销展开态快捷键监听、重置浮窗展开态并暂停 `POST /mail/v1/quick-summary` 轮询，仅保持主面板与设置页正常工作。

## 3. 容器布局与响应式约束

各视口像素级空间预算唯一以[模块 2 §1.2](02-high-density-mailbox-and-reading-pane.md#12-1280800-1440900-空间预算唯一真值) 为准。本模块定义容器级布局规则：

- `.fmail-root` 声明 `container-name: fmail-root; container-type: inline-size;`，内边距 `16px`，列表与阅读区列间距 `8px`。
- 列表列宽采用 `clamp(276px, 26cqi, 328px)`（相对 `.fmail-root` 容器宽度，禁止使用 `vw`），阅读区采用 `flex: 1; min-width: 0;`。
- 断点规则：`@container fmail-root (max-width: 920px)` 切换为单栏钻取模式并提供返回列表按钮；`@container fmail-detail (max-width: 680px)` 将阅读区操作栏收拢为紧凑图标与提示。
- 定位与滚动：全屏写信使用 `.fmail-root` 内部定位（禁止 `100vw`/`100vh` 或逃逸容器的 `position: fixed`）；列表与阅读区独立 `overflow: auto`，满足 `scrollWidth <= clientWidth`。

## 4. Design Tokens、深色主题与纸面隔离

- **语义 Token 映射**：文字、底面、描边、警示、危险态与焦点环全部取自锁定版本存在的 `--dsw-*` 语义 Token 或 `.fmail-*` 别名，不编造未知 Token，也不用裸色值兜底；焦点环宽度使用 `--dsw-focus-ring-width`。
- **纸面与深色模式**：不可信邮件 HTML 在隔离沙箱 iframe 内以局部 `color-scheme: light dark` 与 `prefers-color-scheme` 自适应纸面、文本、引用块和代码底色，避免邮件内联样式反向污染宿主主题；外层工具栏、列表与写信区全部跟随宿主深浅主题。对比度需在建包后经双主题无障碍测试实测。
- **减弱动态效果**：`@media (prefers-reduced-motion: reduce)` 仅限定 `.fmail-root *, .fmail-root *::before, .fmail-root *::after` 关闭过渡与动画。

## 5. 导航、视图状态与键盘交互

### 5.1 Stage 1 信息架构与后续演进位

- **面板顶栏**：Stage 1 仅展示产品名称（小原邮件）、文件夹选择器、只读同步状态与手动刷新按钮、`写邮件` 按钮和设置入口；不渲染 Stage 2–4 尚未启用功能的假按钮。后续 Stage 2 增量挂载「每日晨报」抽屉入口，Stage 3 增量挂载「今日工作台」与「知识与规则」页签。
- **主面板内容**：左侧高密度邮件列表，右侧安全阅读区（回复、全部回复、转发与新写邮件）。
- **视图状态与恢复**：当前选中文件夹与打开邮件属 Client 内存视图状态，IAM 登出、失效或重载时由 Host `GET /bootstrap` 重建。

### 5.2 快捷键（Stage 1 唯一列表）

| 按键 | 生效条件 | 执行行为 |
| --- | --- | --- |
| `J`/`↓`、`K`/`↑` | 邮件面板激活、非输入态、无模态或菜单遮挡 | 选中下一封/上一封邮件并滚动至可见区域，将焦点移至该行打开按钮 |
| `C` | 同上 | 打开新邮件写信窗（不创建发送作业） |
| `R` / `A` / `F` | 当前已打开非垃圾邮件、非输入态 | 分别打开回复 / 全部回复 / 转发草稿窗（需显式点击发送） |
| `U` | 当前已打开邮件、非输入态且传输支持已读回写 | 切换当前邮件的已读/未读状态 |
| `/` | 邮件面板激活、非输入态、无模态或菜单遮挡 | 聚焦顶栏元数据搜索框（按发件人、收件人、主题与摘要筛选当前本地列表） |
| `?` | 同上 | 打开或关闭快捷键帮助浮层 |
| `⌘Enter` / `Ctrl+Enter` | 写信或回复文本域内 | **只保存当前草稿**，不创建确认或发送作业 |
| `Esc` | 邮件面板激活且非 IME 组合态 | 按唯一顺序收口：最顶层模态/发送确认对话框 → 当前浮层/菜单 → 退出全屏写信（或关闭悬浮写信，未保存时先提示）；IME 组合态交还输入法 |
| `Tab` / `Shift+Tab` | 模态与对话框内 | 执行标准焦点圈定，关闭后将焦点归还触发控件 |

单键监听绑定在根组件上并随挂载周期释放。焦点位于输入控件或菜单中时放行单键；处理前检查 `event.isComposing || event.keyCode === 229`。Stage 1.x 顶栏 `/` 仅做受控元数据与摘要过滤（全文 FTS5 留待 Stage 3）且不劫持宿主 `⌘K`/`Ctrl+K`。

### 5.3 浮层、菜单与无障碍焦点

- 同一时刻至多打开一个 `activePopoverId`；点击外部、按 `Esc`、切面板或失活时关闭并归还焦点。菜单使用 `role="menu"`，模态使用 `role="dialog"` + `aria-modal="true"`。
- 邮件列表采用语义 `<ul role="list">`，每行保留可聚焦打开按钮；装饰图标标记 `aria-hidden="true"`。仅保存、发送与可操作错误经 `role="status"` / `aria-live="polite"` 播报。

### 5.4 邮箱连接：主面板与设置页的原生承载

- **入口与顺序**：进入「小原邮件」后按模块 11 §8 的 `auth` 状态优先渲染 `checking` 骨架、连接引导或正常邮箱，不为连接新建页面或全局模态。首次连接/重新验证时自上而下只呈现：`auth.email`、一句说明、一个主按钮。
- **状态呈现**：`needs-login` 显示连接引导或顶部内联提示；`authorizing` 显示等待说明与「取消」；`connected` 直接进入邮箱；`unavailable` 显示非技术原因与下一步。不得以空列表、`MAIL_NOT_BOUND` toast 或原始错误码作为未连接状态。
- **原生视觉与无障碍**：连接页沿用 `.fmail-root` 与 `--dsw-*` Token，与邮件空态使用同一密度和按钮层级；状态变化通过 `role="status"` 温和播报；成功后焦点回主面板标题，取消/失败后回原主按钮，不自动抢焦点。文案规范见[模块 11 §8.4](11-desktop-auth-and-session-bridge.md#84-文案与动作映射)。
- **设置页「邮箱连接」卡片**：挂在既有 `settings.section`（`order: 58`）内，只读展示 `auth.email`、连接状态、`lastVerifiedAt` 本地时间及与主面板相同的唯一主操作；不提供账号切换、邮箱输入框、域名或密码配置。主面板与设置卡片共享同一 Client `auth` 快照，不重复发起 `POST /auth/start`。
- **可选侧栏提示**：宿主提供 `sidebar.panellist.trailing` 时，`needs-login(session-expired)` 优先显示非交互「需验证」；已连接且收件箱已知未读数 `> 0` 时显示紧凑未读计数徽标（超过 99 显示 `99+`）；无连接、未知或未读为 `0` 时不显示 `0`，不新增全局入口。

## 6. 失败处理、验收映射与待确认表

- **失败处理**：可选槽位缺失平滑降级，必需槽位注册失败显式隔离。连接状态优先于邮件列表；`auth.state` 为 `needs-login`/`authorizing`/`unavailable` 时显示[模块 11 §8](11-desktop-auth-and-session-bridge.md#8-原生连接体验与用户旅程) 的连接视图，不显示空白邮件列表或通用报错。`SESSION_EXPIRED` 清空正文内存视图并展示顶部内联「重新验证」横幅；`IAM_DENIED` 走 DSH 身份登录，不显示邮箱登录按钮；`MAIL_NOT_BOUND` 仅作异常兜底，不面向普通用户展示。
- **验收映射**：对应[模块 8 §10](08-v1-implementation-contract.md#10-stage-1v10验收目标) 的 `V1-M1-01`（槽位、TSX+`esbuild` 构建与静态守卫、`.fmail-root` 隔离、`order: 58`）与 `V1-M1-02`（空间布局、键盘/IME/焦点与邮箱连接旅程）。

### 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040A-Q1` | 锁定 `.dsh-version` 下 `sidebar.panellist.trailing` 与 `shell.overlay` 可选槽位的精确声明形状 | 小原 Work 宿主平台组 | M1 建包前 |
