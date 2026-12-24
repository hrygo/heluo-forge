# 模块 1：DSH 宿主外壳融合、Design Tokens 与导航（V1.0）

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040A |
| 文档名称 | 模块 1：DSH 宿主外壳融合、Design Tokens 与导航（V1.0） |
| 版本 | V2.2.0 |
| 文档状态 | 正式发布 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-25 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 当前无 `@heluo/forge-plugin-mail` 实现包或实机结果；本文为待建包目标，不构成验收通过证据。 |
| 模块状态 | V1 核心模块：规划（待建包实现；非插件实现） |

> **文档关系**：所属主设计[小原邮件 DSH 原生集成方案](../xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040 V3.0.0`）；V1.0 实施/API/状态/验收唯一权威见[模块 8](08-v1-implementation-contract.md)（`CORP-DSH-DESIGN-040H`）。本文遵循 [DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md) 与 [小原 Work UI 设计规范](../ui-design-guidelines.md)；离线原型 [coremail-native-migration-demo.html](../../assets/coremail-native-migration-demo.html) 仅用于体验走查，不代表 V1 全部入口。

## 1. 范围与硬约束

- **单一原生面板与真实槽位**：V1.0 只挂载一个原生邮件面板，严格使用锁定 `.dsh-version` 中已核验的公开槽位：`sidebar.panellist`（`id: forge-mail`，`order: 30`）、keyed `main`（`key: forge-mail`）、`settings.section`（`id: forge-mail`，固定 `order: 58`，位于 `xiaoyuan: 55` 与 `devops: 60` 之间，避开当前已占用的 25/29/50/55/60），以及可选槽位 `sidebar.panellist.trailing`、`settings.section.icon`。`shell.overlay` 仅保留为可选短暂提示槽位，不承载持久工作区；禁止声明未核验槽位。
- **零修改宿主源码**：插件不扫描或改写宿主 DOM，不调用 `history.replaceState`，不注册宿主级全局快捷键，也不使用自建 iframe 承载邮件主界面（阅读区不可信 HTML 沙箱除外）。面板退出或卸载时，组件立即清理在途查询、模态、事件监听与定时器。
- **CSS 与容器严格隔离**：所有样式选择器（含媒体查询与容器查询内部规则）统一以 `.fmail-root` 为根，类名使用 `.fmail-*`，容器查询命名为 `fmail-root`、`fmail-mailbox-list`、`fmail-detail`。颜色全部映射宿主 `--dsw-*` 语义 Token，禁止裸写 Hex/`rgb()`/`rgba()`。图标统一使用 `16×16` 线性 SVG（`stroke="currentColor"`、`fill="none"`），禁用功能性 Emoji。`prefers-reduced-motion: reduce` 规则只作用于 `.fmail-root *`，严禁出现全局 `*` 副作用。
- **语言与数据边界**：面向用户的文案统一使用中文，不向用户暴露包名、模型名、协议细节或内部错误码，诊断详情默认折叠。Client 只向模块 8 定义的固定路由提交请求，不传递任意 URL、员工 ID、账号 ID、摘要或版本号等权威字段。V1.0 不接入 AI 或模型能力。

## 2. 真实槽位与装配

| 槽位 | 注册方式 | V1.0 用途 | 禁止行为 |
| --- | --- | --- | --- |
| `sidebar.panellist` | 经宿主公开槽位契约注册列表项 | 展示邮件入口及未读/同步状态（未读获取失败时显示未知，不伪造 `0`） | 自建侧栏、彩色圆角品牌图标、实心字符图标 |
| `main`（keyed） | `key: forge-mail`、`panelId: forge-mail`；经 `ctx.inject(['layout'])` 公开切换 | 渲染 `<MailWorkspace/>`（列表 + 阅读区，以及面板内悬浮/全屏写信与发送状态） | 虚构 `main.workspace`、改写宿主 URL、在非激活面板响应快捷键 |
| `settings.section` | 固定 `order: 58`，单列卡片 `max-width: 720px` | 仅提供同步间隔、OAB 通讯录同步间隔、联系人首选绑定、纯文本发信签名、发送撤销窗口与受保护收件人名单配置（启用独立模块 10 时增设晨报调度卡片）；不提供 DLP 关闭开关 | 虚构 `settings.sections`、静默覆盖已有设置项、渲染无后端支撑的假控件 |
| `sidebar.panellist.trailing` / `settings.section.icon`（可选） | 宿主公开注入；不可用时自动降级 | 显示未读徽标或线性图标 | 因可选槽位缺失导致主面板加载失败 |
| `shell.overlay`（可选） | 仅在宿主确认支持时用于短暂提示 | V1.0 可不启用 | 承载工作区、设置页或写信主体，或将其作为必需依赖 |

若必需槽位注册失败，Host 在 `apply` 阶段显式报错并隔离故障，不拖垮其他插件，也不静默吞错制造假成功。

## 3. 容器布局与响应式约束

各视口下的像素级空间预算统一以[模块 2](02-high-density-mailbox-and-reading-pane.md) §1.2 为唯一真值（`1280×800` 下列表 `276px` / 阅读净宽 `756px`、`1440×900` 下列表 `316px` / 阅读净宽 `876px`）。本模块规定容器级布局约束：

- `.fmail-root` 声明 `container-name: fmail-root; container-type: inline-size;`，内边距 `16px`，列表与阅读区列间距 `8px`。
- 列表列宽采用 `clamp(276px, 26cqi, 328px)`（相对 `.fmail-root` 容器宽度，禁止使用 `vw`），阅读区采用 `flex: 1; min-width: 0;`。
- 断点规则：`@container fmail-root (max-width: 920px)` 将双栏切换为单栏钻取模式并提供返回列表按钮；`@container fmail-detail (max-width: 680px)` 将阅读区操作栏收拢为紧凑图标与提示。
- 定位与滚动：全屏写信使用 `.fmail-root` 内部定位（禁止 `100vw`/`100vh` 或逃逸容器的 `position: fixed`）；列表与阅读区各自独立 `overflow: auto`，任何视口下满足 `scrollWidth <= clientWidth`。

## 4. Design Tokens、深色主题与纸面隔离

- **语义 Token 映射**：文字、底面、描边、警示、危险态与焦点环全部取自锁定版本存在的 `--dsw-*` 语义 Token 或 `.fmail-*` 别名，不编造未知 Token，也不用裸色值兜底；焦点环宽度使用 `--dsw-focus-ring-width`。
- **纸面与深色模式**：不可信邮件 HTML 在隔离沙箱 iframe 内以白底深字呈现，避免邮件内联样式反向污染宿主主题；外层工具栏、列表与写信区全部跟随宿主深浅主题。对比度指标需在建包后使用自动化无障碍工具与双主题矩阵实测，当前不宣称已测通过。
- **减弱动态效果**：在 `@media (prefers-reduced-motion: reduce)` 下，仅限定 `.fmail-root *, .fmail-root *::before, .fmail-root *::after` 关闭过渡与动画，不写入任何全局 `html`/`body`/`*` 规则。

## 5. 导航、视图状态与键盘交互

### 5.1 V1.0 信息架构

- **面板顶栏**：仅包含产品名称（小原邮件）、文件夹选择器（按服务端角色展示，无数据时呈空态）、只读同步状态与手动刷新按钮、`写邮件` 按钮和设置入口。不展示搜索框、优先级、规则、知识、模板、待办、AI 或批量工具入口，也不渲染禁用状态的占位假按钮。
- **主面板内容**：左侧展示高密度邮件列表（未读标识、发件人、主题、时间、垃圾态），右侧展示阅读区（白名单邮件头、沙箱正文、空态）。阅读区仅提供回复、全部回复、转发（纯文本引用）与新写邮件操作，不含星标、归档、稍后提醒、标垃圾、导出、附件或伴随小原。
- **视图状态与恢复**：当前选中文件夹与当前打开邮件属于 Client 内存视图状态，在切换账号、IAM 失效或页面重载时由 Host `bootstrap` 接口重建。插件不向宿主 URL 写入路由状态，V1.0 也不承诺跨重启记住上次选中邮件。

### 5.2 快捷键（唯一 V1 列表）

| 按键 | 生效条件 | 执行行为 |
| --- | --- | --- |
| `J`/`↓`、`K`/`↑` | 邮件面板激活、非输入态、无模态或菜单遮挡 | 选中下一封/上一封邮件并滚动至可见区域，将焦点移至该行打开按钮 |
| `C` | 同上 | 打开新邮件写信窗（不创建发送作业） |
| `R` | 当前已打开非垃圾邮件、非输入态 | 打开回复草稿窗（需显式点击发送，不直接发送） |
| `?` | 同上 | 打开或关闭快捷键帮助浮层，帮助内容完整列出本表快捷键与 `Esc` 顺序 |
| `⌘Enter` / `Ctrl+Enter` | 写信或回复文本域内 | **只保存当前草稿**，不创建确认或发送作业，不触发发送 |
| `Esc` | 邮件面板激活且非 IME 组合态 | 按唯一顺序收口：最顶层模态/发送确认对话框 → 当前浮层/菜单 → 退出全屏写信（或关闭悬浮写信，未保存时先提示）；IME 组合态的 `Esc` 交还输入法 |
| `Tab` / `Shift+Tab` | 模态与对话框内 | 执行标准焦点圈定，关闭后将焦点归还触发控件 |

单键监听绑定在根组件上并随挂载周期释放，不挂载常驻 `window`/`document` 全局监听。当焦点位于 `input`、`textarea`、`select`、`contenteditable`、`[role="textbox"]`、`[role="combobox"]` 或菜单中时，组件放行单键事件；按键处理前先检查 `event.isComposing || event.keyCode === 229`，不拦截 IME 事件，也不劫持系统保留键。V1.0 不提供任何键盘触发发送或确认的快捷键。

### 5.3 浮层、菜单与无障碍焦点

- 同一时刻至多打开一个 `activePopoverId`（文件夹菜单、同步状态、`?` 帮助）；点击外部、按 `Esc`、切换面板或失活时立即关闭并将焦点归还触发控件。菜单采用 `role="menu"`（支持上下方向键、`Home`/`End`、`Esc`）；模态对话框采用 `role="dialog"` 与 `aria-modal="true"` 并圈定焦点。
- 邮件列表采用语义 `<ul role="list">`，每行保留可聚焦打开按钮（不使用 `role="listbox"` 包裹多按钮）；按钮具备可读名称，装饰图标标记 `aria-hidden="true"`。仅保存、发送与可操作错误通过 `role="status"` / `aria-live="polite"` 播报，常规列表刷新不打断读屏。所有可交互控件均提供 `:focus-visible` 焦点环，视觉隐藏文本仅使用 `.fmail-sr-only`。

## 6. 失败处理、验收映射与模块边界

- **失败处理**：可选槽位缺失时平滑降级，必需槽位注册失败时输出可诊断错误而不影响其他插件；未读统计不可用时隐藏或显示未知，不伪造 `0`。Host 返回 401/403 时，Client 清空内存邮件内容、展示通用中文提示并引导重新认证。
- **验收映射**：本模块对应[模块 8 §10](08-v1-implementation-contract.md#10-v10-验收全部是待执行目标归一到唯一里程碑) 的 `V1-M1-01`（槽位、路由、CSS `.fmail-root` 隔离、`prefers-reduced-motion` 根限定、`order: 58` 与零延期入口）及 `V1-M1-02`（四档空间无溢出、1280 视口实测 ≥5 完整行且阅读区 ≥68%、键盘/IME/焦点闭环）。
- **边界分工**：模块 2 负责列表、空间预算真值与 HTML 沙箱；模块 3 负责写信与发送状态；模块 6 负责安全、同步与传输；模块 8 为 V1.0 唯一实施合同；模块 10 为独立原生增强模块（晨报工作台，可单独排期启用）；模块 4/5/7/9 为非 V1 规划存档，不在本模块注册任何入口。
