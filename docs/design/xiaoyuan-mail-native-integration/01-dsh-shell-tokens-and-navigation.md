# 模块 1：DSH 宿主外壳融合、Design Tokens 与导航规范详设

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040A |
| 文档名称 | 模块 1：DSH 宿主外壳融合、Design Tokens 与导航规范详设 |
| 版本 | V2.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 门禁 | 逐模块设计索引登记；离线原型交互评审；插件实现阶段的 Token、插槽契约、i18n、包结构及装配单测，以及 macOS/Windows/Linux 四档视口与双主题实机冒烟待验收 |
| 模块状态 | 方案评审与离线交互原型（原型不是插件实现；待建包实现） |

> 所属主设计：[小原邮件（Zy-Mail）DSH 原生集成与体验改造方案](../xiaoyuan-mail-native-integration.md)（CORP-DSH-DESIGN-040 V1.1） · 对应阶段：Phase 1（UI 壳层、Token 收敛与核心导航） · 交互原型：[coremail-native-migration-demo.html](../../assets/coremail-native-migration-demo.html)（仅设计阶段交互走查，不是插件实现或门禁证据）。
>
> 遵循与衔接规范：[小原 Work 产品 UI 设计规范](../ui-design-guidelines.md)（CORP-DSH-DESIGN-036）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003）、[Coremail「一壳两用」与双形态架构总方案](../coremail-dual-mode-architecture.md)（CORP-DSH-DESIGN-032）及[子方案 7：前端双态响应式与容器查询适配](../coremail-dual-mode/07-responsive-layout-and-embed-adaptation.md)（CORP-DSH-DESIGN-032G）。

## 1. 模块定位、演进背景与架构红线

### 1.1 从「独立壳 / iframe 融合」向「DSH 原生一级面板」演进

本模块规划将原独立桌面客户端 Zy-Mail（`Zy-Mail/webui/src/`）收敛为「小原 Work」（DSH 宿主）的一级原生插件 `@heluo/forge-plugin-mail`。对比既有两种落地形态，原生插件形态以消除双层窗口 Chrome 与双侧栏空间挤压为目标；本模块尚未建包，下表所列原生插件空间数值为待实测的目标估算，032G 列为该子设计的既有取值：

| 对比维度 | 原独立 Zy-Mail 客户端 | `CORP-DSH-DESIGN-032G`（`?embed=dsh` 同源 `iframe`） | 本方案 `@heluo/forge-plugin-mail`（DSH 原生 `main` 面板，目标估算） |
| --- | --- | --- | --- |
| 宿主侧栏 + 内部侧栏开销（`1440px` 屏） | 单侧栏 `190px` | DSH `240px` + 内部图标轨 `56px` = `296px` | 仅 DSH 侧栏 `224px–240px`（折叠态 `64px`），**邮件内零二级侧栏** |
| 可用主阅读区净宽（`1440px` 屏，列表 `312px`） | `~810px` | `~800px`（依赖 `iframe` 视口隔离与桥接同步） | **`~860px–890px`**（DSH 侧栏折叠后达 `~1040px`） |
| 主题与字体同步 | 自有 `tokens.css` 浅色为主 | 需经 `heluo-dsh-mail/v1` `postMessage` 跨帧同步 | 直接消费宿主 `--dsw-*` CSS 变量，浅/深双主题零延迟无缝跟随 |
| 浮层与弹窗边界 | 独立视口 | 受 `iframe` 边界裁切，跨帧确认需桥接 `shell.overlay` | 原生共享宿主 React 运行时与 `shell.overlay`，无跨帧通信开销 |
| 命名与演替边界 | 独立分发 | 作为双态交付基线存在（`CORP-DSH-DESIGN-032`） | 不替代或废止 `032` 基线；**同一用户严禁同时暴露两个邮件入口**（不得重复注册同一 `sidebar.panellist`/`main` key），旧入口下线条件写入实施计划 |

### 1.2 六条不可妥协的架构红线

1. **宿主零侵入**：全部入口、工作区、设置分区与跨面板提示均通过 DSH 正式 `ctx.slots.inject` / `ctx.slots.register` 注册挂载，**严禁**扫描、移动或覆写宿主 DOM，严禁自建应用根或使用 `iframe` 承载邮件主界面。
2. **目标版本唯一真源**：目标 DSH 版本以仓库根 [`.dsh-version`](../../../.dsh-version) 为唯一真源，不在设计文档目标 SDK 栏或运行时硬编码分支版本号。
3. **强制宿主 Token 零硬编码**：插件内全部颜色、背景、边框、圆角、字号与焦点环必须消费 `--dsw-*` 语义 Token，严禁裸 Hex、原始 `rgb()`/`rgba()` 及废弃变量；半透明浅底色一律由 `color-mix(in srgb, <token> <pct>%, transparent)` 派生。
4. **单文件样式隔离与释放**：遵循 `CORP-DSH-ENG-003` P1 单 bundle 形态，全部类名统一加包级唯一前缀 `.fmail-*`；样式采用 `<style data-plugin-css="@heluo/forge-plugin-mail/client.css">` 配合 `ctx.effect` 清理函数或在 React 根组件内联 `<style>` 随卸载释放；`@media (prefers-reduced-motion: reduce)` **必须限定在 `.fmail-root` 作用域内**（修复原 Zy-Mail `index.css` 裸写全局 `*` 规则会污染宿主的问题）；功能图标统一使用内联 SVG 线性图标（`currentColor`、`fill="none"`），不得用 emoji、实心字符或彩色品牌图标代替。
5. **纯终端用户中文文案**：面向员工的产品名称统一为 **`小原 Work`**（英文 `XiaoYuan Work`），邮件模块称为 **`小原邮件`**；主视图严禁泄漏包名（`@heluo/*`）、内部模型名、协议或错误枚举码（排查明细统一收拢于默认折叠的 `<details>` 诊断区）。
6. **严禁篡改宿主浏览器 URL**：原 Zy-Mail `navigation.ts` 通过 `window.history.replaceState` 写入 `?view=&mail_id=`，在 DSH 单页宿主内直接改写全局 URL 会破坏宿主路由与其他面板状态；原生插件必须改为插件作用域内状态与 Host `storageDomain`（或插件自有用户隔离目录）持久化。

## 2. DSH 真实插槽契约与包、装配规范

### 2.1 包清单与运行期装配边界

- **规划包名**：`@heluo/forge-plugin-mail`（Host + Client 复合插件，单包交付）。
- **包清单关键字段**：`private: true`、`engines.dsh` 兼容仓库根 [`.dsh-version`](../../../.dsh-version) 锁定版本、真实 `scripts.test = "node --test"`、`exports` 覆盖 `.` / `./client` / `./package.json` / `./icon` / `./locale/*.json`、`dsh.bundle.patch: "./cordis.patch.yml"`、`dsh.client: { platform: "web", immediately: true, inject: ["slots", "locale"] }`。
- **底座门控与依赖边界**：`peerDependencies` 仅声明 `@heluo/forge-enterprise-bundle: "workspace:*"` 与可选 `react`（`peerDependenciesMeta.react.optional = true`）；IAM、凭据、DOP、Gitee、专家等为运行期 Host 服务，不写成 npm peer，也不跨包导入源码。`cordis.patch.yml` 以 `cordis:group` 声明 `forgeEnterpriseBase: true` 与 `forgeEnterpriseBase@<精确底座版本>: true` 门控，底座未就绪时不加载插件。
- **扩展登记**：建包落地时须同步登记 `services/forge-desktop/enterprise-config.mjs` 与 `deploy/build.json` 的 `build.desktopExtensions`，未登记前不宣称随员工包交付。

### 2.2 真实 DSH 插槽映射表（对齐主设计 §4.2）

| DSH 扩展点 / 服务 | 类型 | 注册契约与职责 | 缺失/降级与禁止事项 |
| --- | --- | --- | --- |
| `sidebar.panellist` | list（必选） | `id: 'forge-mail'`、`order: 30`、标签由 `locale` 提供；图标采用 `16×16`、`stroke="currentColor"`、`strokeWidth: 1.7`、`fill="none"` 线性信封 SVG | 禁止自建侧栏品牌区/对话列表；禁止使用彩色圆角品牌图标或实心字符替代功能图标 |
| `sidebar.panellist.trailing` | list（可选） | 经 `ctx.slots.inject('sidebar.panellist.trailing', ...)` 等待宿主声明后，以同 `id: 'forge-mail'` 注册只读未读/待审计数（计数为 `0` 自动隐藏），呈现样式遵循宿主槽位 | 宿主未声明该槽位时自动降级为在邮件 `main` 面板顶栏展示计数，**严禁直接操作宿主侧栏 DOM** |
| `main` | keyed（必选） | `key: 'forge-mail'`、`panelId: 'forge-mail'`，挂载 `<MailWorkspace />` 承载顶栏与六大子视图；经 `ctx.inject(['layout'])` 调用 `layout.selectPanel('forge-mail')` 进入、`layout.selectPanel(null)` 返回主对话 | 不存在 `main.workspace`；不替换宿主外壳、不自建第二套 AI 对话页 |
| `settings.section` | list（必选） | `id: 'forge-mail'`，在设置侧栏分配**唯一 `order`**（避开 `CORP-DSH-DESIGN-036 §4.1` 既有的 `order: 25` 冲突区间，建议评审分配 `order: 58` 位于 `xiaoyuan(55)` 与 `devops(60)` 之间）；单列卡片 `max-width: 720px` | 不发明 `settings.sections`；不重复底座的企业账号、模型或网关配置 |
| `settings.section.icon` | keyed（可选） | 经 `ctx.slots.inject('settings.section.icon', ...)` 注册同 `id: 'forge-mail'` 的 `16×16` 线性图标 | 宿主未声明时自动降级为文字标题 |
| `shell.overlay` | list（可选） | 仅用于跨面板高风险确认（如主对话交接草稿冲突三选一）与全局短暂 Toast | 严禁将持久工作区、设置页或写信主界面挂入 `shell.overlay` |
| `conversation.input.right` | list（可选，按需） | 预留紧凑型「引用邮件」小动作按钮（单图标按钮），用于对话中快速挂载邮件摘录 | 严禁在该槽位渲染完整输入框或复制宿主对话界面 |

## 3. 桌面壳窗口 Chrome、多平台安全区与响应式空间预算

### 3.1 多平台窗口安全区与防碰撞约束

宿主原生标题栏、交通灯/窗口按钮、窗口最小尺寸与侧栏折叠由 DSH 桌面壳管理（实现依据 `services/forge-desktop/src/window-chrome.mjs`）。插入 `main` 槽位的邮件面板只负责宿主内容区内部布局，不重复声明窗口拖拽区、不创建覆盖宿主 chrome 的顶层图层，也不读取 Electron Window Controls Overlay 状态、私有 CSS 变量或窗口安全区像素来绕过宿主布局。以下约束用于集成与实机验收：

| 平台 | 宿主窗口 Chrome 特征 | 插件边界与验收约束 |
| --- | --- | --- |
| **macOS（`darwin`）** | 宿主以 `titleBarStyle: 'hidden'` 管理交通灯与侧栏折叠按钮；窗口化与全屏的安全区不同，由宿主壳层处理 | 邮件 `main` 面板位于宿主侧栏右侧的内容区；顶栏只在内容区内布局，不覆盖交通灯或折叠按钮，不声明 `-webkit-app-region: drag` 劫持控件。窗口化/全屏验证无遮挡与无重复 chrome。 |
| **Windows（`win32`）** | 宿主以 Window Controls Overlay / `geometrychange` 管理原生最小化、最大化、关闭按钮的右上角避让；安全区由宿主壳层计算 | 插件不从封面/顶栏硬编码 `140px`、`240px` 等宿主像素或推算 WCO 位置。宿主内容区应已避让原生窗口按钮；验收时检查 `?` 帮助、同步胶囊等插件控件未被遮挡，发现不足按宿主壳层问题修复。 |
| **Linux（银河麒麟 / 统信 UOS）** | `1x` 低 DPI 显示器比例高；部分桌面环境窗口装饰由窗口管理器接管；宿主最小窗口为 `960×640` | 插件内 `0.5px` 细描边在 `@media (max-resolution: 1.5dppx)` 回退为 `1px solid var(--dsw-alias-border-l4)`，保持 `1x` 下清晰；在 `960×640` 宿主最小窗口内不横向溢出。 |

### 3.2 四档典型窗口空间预算与容器查询（`@container`）

邮件根容器 `.fmail-root` 占满 `main` 面板 `100%` 高度（`height: 100%; width: 100%; overflow: hidden; container-type: inline-size; container-name: fmail-root;`），阅读区 `.fmail-detail-pane` 声明 `container-type: inline-size; container-name: fmail-detail;`；严禁使用 `100vw` 防止产生横向滚动条，所有 Flex / Grid 子项默认 `min-width: 0`，长主题与 URL 启用 `overflow-wrap: anywhere`：

| 外层窗口宽 | DSH 侧栏状态 | 邮件面板净宽 | 列表列宽 | 阅读 / 协同区净宽 | 自适应降级策略 |
| --- | --- | --- | --- | --- | --- |
| **`1440px`**（主力 14 寸） | 展开 `224px` | `1216px` | `clamp(276px, 26cqi, 328px)`（`316px`） | **`~880px`**（占比 `72%`） | 完整三区体验；打开 `340px` 伴随小原抽屉后阅读区仍余 `~540px` |
| **`1280px`**（13 寸标配） | 展开 `224px` | `1056px` | `276px` | **`~760px`**（占比 `72%`） | 首屏清晰展示 ≥5 封邮件；顶栏搜索框自动收敛为紧凑触发钮 |
| **`1024px`**（分屏） | 折叠 `64px` | `960px` | `276px` | **`~664px`** | `@container fmail-detail (max-width: 680px)` 触发阅读操作条紧凑图标态，零折行溢出 |
| **`960×640`**（最小窗） | 折叠 `64px` / 展开 `224px` | `896px` / `736px` | `@container fmail-root (max-width: 920px)` 切单栏钻取 | 单栏全宽 `100%` | 列表与阅读区切换为单栏钻取（带「返回列表」按钮）；伴随小原切换为覆盖抽屉，保证 `scrollWidth <= clientWidth` |

断点判据：`.fmail-root` 宽度 `<= 920px` 时列表/阅读从双栏切单栏钻取（`960×640` 最小窗折叠侧栏的 `896px` 与展开侧栏的 `736px` 均满足）；`.fmail-detail` 宽度 `<= 680px` 时进入紧凑操作条（`1024px` 分屏面板的 `~664px` 阅读区满足）。

> **CSS Containment 与宿主边界护栏**：`.fmail-root`、`.fmail-list-pane`、`.fmail-detail-pane` 仅声明 `container-type: inline-size`（严禁 `size`，避免高度塌陷）。由于 container containment 会成为后续 `position: fixed` 的包含块，全屏写信、邮件域搜索与面板内模态**不得**用 `100vw`/`100vh` 越过宿主面板，也**不得**直接 Portal 到宿主 `document.body`；应以 `.fmail-root` 为定位包含块，在根内以与滚动子容器同级的绝对定位覆盖层渲染（避免被内层 `overflow` 裁切），并随面板切换/卸载释放。确需跨面板显示的确认/Toast 才通过可选 `shell.overlay` 槽位注册；该槽位不可用时保留面板内提示，不写宿主 DOM。

## 4. Design Tokens 收敛与 Zy-Mail 样式迁移规范

### 4.1 Zy-Mail 存量变量 → DSH `--dsw-*` 权威映射矩阵

为平滑迁移原 Zy-Mail（`webui/src/styles/tokens.css` 与 `index.css`）的成熟视觉层次，并按 `CORP-DSH-DESIGN-036` 的准入要求完成验收（当前没有实现或门禁通过证据），统一按语义映射至宿主 `--dsw-*` 变量（深色模式遵循「层级亮度递进代替重阴影 + 降低强调色饱和度 + 避免纯白眩光」原则）：

| 语义层级 | 原 Zy-Mail 变量 | 强制目标 DSH Token | 用途与双主题说明 |
| --- | --- | --- | --- |
| 主画布 / 间隙底板 | `--surface-app` / `--color-slate-50` | `--dsw-alias-bg-layer-2` | 工作区底板、批量选择条、分段控件底槽、骨架屏 |
| 卡片与主容器表面 | `--native-pane-bg` / `--surface-default` | `--dsw-alias-bg-layer-1`（设置区用 `--dsw-alias-settings-card-fill`） | 邮件列表卡片、阅读区、审批台、写信纸面、设置卡片 |
| 浮层与遮罩背景 | `--native-popover-bg` / backdrop | `--dsw-alias-bg-layer-1` + `--dsw-alias-bg-mask-1` | 下拉菜单、帮助浮层、模态框遮罩 |
| 边框与细分隔线 | `--native-chrome-border` / `--border-card` / `--border-subtle` | `--dsw-alias-settings-card-stroke` / `--dsw-alias-border-l2` / `--dsw-alias-border-l3` / `--dsw-alias-border-l4` | 卡片描边、控件边框、`0.5px` 行分隔线（`1x` DPI 回退 `1px`） |
| 文本三级阶梯 | `--text-primary` / `--text-secondary` / `--text-muted` | `--dsw-alias-label-primary` / `--dsw-alias-label-secondary` / `--dsw-alias-label-tertiary` | 未读主题与标题、正文与发件人、时间与单行摘要 |
| 反白前景与主按钮 | `--action-primary-bg` / `--action-primary-fg` | `--dsw-alias-button-primary-fill` / `--dsw-alias-button-primary-hover` / `--dsw-alias-label-primary-foreground` | 「写邮件」「批准并发送」主 CTA 及反白文字 |
| 幽灵/悬停交互底 | `--native-toolbar-btn-hover-bg` | `--dsw-alias-button-floating-hover` | 顶栏按钮、列表项悬停、次级操作悬停 |
| 语义状态色（强调/成功/警示/危险/静默） | `--accent-blue` / `--status-success-fg` / `--status-warning-fg` / `--status-danger-fg` | `--dsw-alias-state-business-primary` / `--dsw-alias-state-success-primary` / `--dsw-alias-state-warn-primary` / `--dsw-alias-state-error-primary` / `--dsw-alias-state-idle-primary` | 选中左 3px 蓝条、未读圆点、已处理、`P0`/外部域告警、本地发前敏感信息提示；浅底色一律用 `color-mix(in srgb, var(--dsw-alias-state-*) 12%, transparent)` 派生 |
| 焦点环与圆角 | `--focus-color` / `--radius-xs..xl` | `--dsw-focus-ring-width` + `--dsw-alias-state-business-primary`；`--dsw-radius-xs`（回退 `4px`）~ `--dsw-radius-xl`（回退 `16px`） | 键盘 `:focus-visible` 外框与统一圆角阶梯 |
| 字体与等宽数字 | `--font-sans` / `--font-mono` | `font: var(--dsw-font-s-14, 14px/1.5 sans-serif)` / `var(--dsw-font-m-18, 18px/26px sans-serif)` / `var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)` | 强制写全 `<font-size>/<line-height>` 回退；时间、计数、页码与单号统一 `font-variant-numeric: tabular-nums` |

### 4.2 禁用变量黑名单与 HTML 邮件正文深色模式隔离

- **禁用清单（CI 自动拦截）**：禁止出现任何裸 Hex（`#xxx`）、`rgb()`/`rgba()`，以及废弃/非标变量 `--dsw-static-*`、`--dsw-alias-brand-primary`、`--dsw-alias-label-primary-inverted`、`--dsw-alias-state-warning-primary`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-border-subtle`、`--dsw-alias-border-secondary`、`--dsw-alias-bg-surface`、`--dsw-alias-bg-hover`、`--dsw-alias-radius-m`。
- **HTML 富文本邮件正文纸面保护（关键体验细节）**：大量外部及系统通知 HTML 邮件自带深色文字却未声明浅色背景。在深色主题下，阅读区的富文本容器（`.fmail-rich-body-stage`）须借鉴 Apple Mail 与 Zy-Mail `.mail-detail__body-stage--dark` 实践，提供**隔离阅读纸面容器**（默认保持可读纸面对比度并支持单封切换「适配深色 / 原始纸面」），防止深底黑字无法阅读。

## 5. 顶栏信息架构、导航状态迁移与浮层/无障碍契约

### 5.1 视图收敛：从 Zy-Mail 11 个分散视图收束为 4 页签 × 6 子视图

原 Zy-Mail `navigation.ts` 维护 11 个顶层 `PrimaryAppView`（`today` / `mail` / `compose` / `search` / `mail-drafts` / `actions` / `jobs` / `priority-rules` / `protected-recipients` / `service-status` / `knowledge-workbench`），顶层入口过多导致认知负担高。本方案按高频决策路径收敛至单行 `48px` 顶栏：

| 顶栏位置 | 控件 / 页签 | 收敛承载的原 Zy-Mail 视图与能力 | 交互与状态联动 |
| --- | --- | --- | --- |
| 左侧主页签（`role="tablist"`） | `今日工作台` | `today` + `actions`（邮件待办内嵌子切换） | 展示当日高优待办计数；与收件箱实时双向同步 |
| 左侧主页签 | `收件箱`（下拉箭头为线性 SVG 图标） | `mail`（收件箱 / 重要星标 / 稍后提醒 / 项目分组 / 发件箱 / 已归档 / 垃圾邮件） | 点击已激活页签或下拉箭头展开文件夹浮层；显示未读数 |
| 左侧主页签 | `审批台` | `mail-drafts`（AI 代拟待审与历史） | 显示待人工确认计数；支持从草稿深链直达 |
| 左侧主页签 | `知识与规则` | `knowledge-workbench` + `priority-rules` + 附件中心 | 2-Pane 顶部分段切换，集中承载长期知识与分诊规则 |
| 右侧效率工具组 | 邮件域搜索触发器（点击；`/` 仅在邮件面板激活且焦点不在输入控件时） | `search`（当前邮箱账号内非垃圾邮件、非垃圾附件名、已确认知识卡片与待办的统一检索弹层） | 点击或在允许条件下打开面板内搜索弹层，不挤占常驻顶栏宽度；不占用宿主 `⌘K` 等全局快捷键；草稿、垃圾邮件及其附件不入索引 |
| 右侧效率工具组 | `写邮件` 主 CTA（`C`） | `compose`（悬浮抽屉 ↔ 全屏 780px 专注写信） | 支持 Keep-Alive 自动暂存，切页签不丢失草稿 |
| 右侧效率工具组 | `伴随小原` 开关 | 邮件面板内本地伴随上下文侧栏 | 折叠/展开右侧伴随抽屉，支持锁定邮件与主对话草稿交接 |
| 右侧效率工具组 | 同步状态胶囊 + `?` 帮助 | `service-status` + `jobs`（收敛至同步状态浮层）+ 快捷键面板 | 同步异常时胶囊高亮警示并支持展开排查明细；`?` 弹出快捷键与使用帮助 |

> 原 `protected-recipients`（受保护收件人 / 外部域白名单）与同步周期、发信撤回时长等低频配置统一收拢至 DSH `settings.section`（`id: 'forge-mail'`），彻底净化高频主工作区。

### 5.2 导航状态持久化与深链路由（替代 `history.replaceState`）

- **状态模型**：`MailNavState = { activeTab, folder, mailId, threadAnchorId, knowledgeEntryId, approvalDraftId, listMode }` 的常规交互状态驻留插件根状态；需跨重启保留的导航状态由本插件 Host 路由写入宿主 `storageDomain`（或插件自有用户隔离目录），按当前员工账号 ID 隔离。Client 不直接读写宿主内部存储，不存凭据或邮件正文；退出登录或切换账号时清空内存态与可重建缓存，不擅自删除未发送草稿；**严禁写入或覆盖 DSH 宿主 `window.location` 查询串或宿主路由状态**。
- **跨面板直达入口**：外部通知或任务需直达特定草稿（`approvalDraftId`）或邮件（`mailId`）时，只使用 DSH 公开的 `layout.selectPanel('forge-mail')` 与宿主允许的面板导航能力，再由本插件 Host 路由/自有会话状态传入目标导航参数；不依赖 URL 参数、跨插件事件总线或未公开宿主事件。若宿主未提供可用直达接口，则退化为由用户先打开邮件面板再在插件内定位，不自造桥接层。

### 5.3 浮层收口协议（Popover Contract）与 WAI-ARIA 无障碍规范

针对早期原型中右上角 `?` 帮助弹窗弹出后无法关闭的缺陷，并结合 WAI-ARIA Dialog/Popover 最佳实践，确立强约束状态机：

1. **单一激活浮层与统一收口**：所有下拉菜单（文件夹菜单、批量选择预设菜单、优先级覆写菜单、同步状态浮层、`?` 帮助浮层）均受单一状态 `activePopoverId: string | null` 控制（同一时刻至多展开 1 个浮层），禁止维护分散布尔值或硬编码 ID 白名单关闭。
2. **三路径必关保证**：
   - 点击当前浮层及其触发按钮之外的任意区域（基于容器 ref `contains(target)` 的 `pointerdown` / `click` 监听）；
   - 按下 `Escape` 键（`keydown` 仅在邮件面板激活、当前不在输入法组合态时监听，随面板失活/卸载释放；不拦截宿主其他面板的键盘输入。优先关闭最顶层模态窗，其次关闭浮层，最后退出全屏写信态；组合态中的 `Esc` 交还输入法）；
   - 点击浮层内动作项、切换顶栏主页签、或点击右上角关闭按钮。
3. **焦点管理与键盘导航（WAI-ARIA）**：
   - 触发按钮声明 `aria-haspopup="menu"|"dialog"` 与 `aria-expanded={isOpen}`；浮层/模态窗声明 `role="menu"` 或 `role="dialog" aria-modal="true"`；
   - 面板内模态（邮件域搜索弹层、全屏写信、原生联动弹窗）打开时自动将焦点移入首个可聚焦控件并启用 **Tab 焦点循环（Focus Trap）**，防止焦点泄漏至背景正文；关闭时**强制将焦点还原至原触发按钮**；
   - 顶栏主页签组采用 **Roving `tabindex`**（`ArrowLeft` / `ArrowRight` 切换，激活项 `tabIndex={0}`、其余 `-1`）；所有可交互控件使用 `outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-alias-state-business-primary)` 保留 `:focus-visible` 焦点环；纯装饰 SVG 标注 `aria-hidden="true"`；状态回执使用 `role="status" aria-live="polite"`，高危安全提示使用 `role="alert"`。
4. **中文输入法（IME）与输入态快捷键保护**：
   - 监听 `Enter` 提交或发送时必须守卫 `!event.isComposing && event.keyCode !== 229`，严禁中文选词上屏时误触发；
   - 单键效率快捷键（`J`/`K`/`C`/`R`/`S`/`A`/`E`/`/`/`?`）仅在邮件面板激活、焦点位于 `.fmail-root` 且不在 `input`、`textarea`、`select`、`[contenteditable="true"]` 或输入法组合态时生效；不得注册宿主全局快捷键，不劫持其他面板的输入。

## 6. 工程门禁、失败模式与验收矩阵

### 6.1 自动化 CI 门禁（对齐 `packages/forge-plugin-devops-workbench/test/design-tokens.test.mjs`）

以下测试均为建包实现阶段的门禁；当前尚无 `@heluo/forge-plugin-mail` 包或这些测试文件，也未执行对应实机验收：

1. **`design-tokens.test.mjs`**：在 Node `vm` 沙箱中加载 `client.js`，捕获全部注册槽位与组件注入的 CSS 文本，断言：
   - 覆盖核心 `--dsw-alias-*`、`--dsw-radius-*`、`--dsw-font-s-14`、`--dsw-font-mono`、`--dsw-focus-ring-width`；
   - 零裸 Hex 色值、零 `rgb()`/`rgba()`、零废弃变量、零 `undefinedpx`/`NaN`；
   - `font: var(--dsw-font-s-14, ...)` 回退值均含合法 `<font-size>/<line-height>`；
   - 存在 `prefers-reduced-motion: reduce` 且**严禁**出现裸全局 `* {` 规则。
2. **`slots-and-i18n.test.mjs`**：验证 `sidebar.panellist`、`main`（keyed）、`settings.section` 注册契约与 `ctx.effect` 卸载清理；验证可选槽位（`sidebar.panellist.trailing`、`settings.section.icon`）缺失时零异常降级；验证 `locale/zh.json` 与 `locale/en.json` 键集 100% 一致且主视图文案不含内部工程黑名单词。
3. **`package-shape.test.mjs`**：校验 `private`、`engines.dsh` 对仓库根 `.dsh-version` 的兼容范围、可运行 `scripts.test`、`exports`/`dsh.bundle.patch`/`dsh.client`、`peerDependencies` 仅含企业底座与可选 `react`；校验 `cordis.patch.yml` 的 `forgeEnterpriseBase` 及精确版本门控，以及 `services/forge-desktop/enterprise-config.mjs` 扩展表与 `deploy/build.json` 的 `build.desktopExtensions` 登记。未登记前不得宣称随员工包交付。

### 6.2 失败模式与退化处理

| 异常场景 | 预期行为与降级策略 |
| --- | --- |
| 宿主未声明可选槽位（`sidebar.panellist.trailing` / `settings.section.icon`） | `ctx.slots.inject` 不抛错，未读/待审计数在邮件 `main` 面板顶栏呈现，设置项退化为纯文本标题 |
| 宿主主题变量暂时缺失 | 仅按 `CORP-DSH-DESIGN-036` 允许的回退写法处理 `font` 简写与圆角 Token，不引入裸色值或第二套主题；目标宿主版本以 `.dsh-version` 为唯一真源，不为旧版宿主另设兼容分支 |
| 窄屏缩窗至 `960×640` 或打开多个浮层 | 自动切单栏钻取且保证 `scrollWidth <= clientWidth`；单一 `activePopoverId` 确保浮层互斥不叠加，按 `Esc` 逐层收起 |
| 与 `CORP-DSH-DESIGN-032` 旧融合入口可能并存 | 交付与发布配置必须在实施前冻结演替关系，保证同一用户只暴露一个邮件入口（禁止重复注册相同 `sidebar.panellist`/`main` key）；本插件不运行期探测、停用或改写旧入口，宿主若拒绝重复 key 则按宿主契约失败，不静默双开。 |

### 6.3 端到端实机验收矩阵

以下为建包实现后的实机验收目标；当前设计阶段尚无通过记录。

| 编号 | 验收维度 | 覆盖场景 | 通过标准 |
| --- | --- | --- | --- |
| **M1-01** | 静态门禁与样式隔离 | 运行 `design-tokens.test.mjs`、`slots-and-i18n.test.mjs`、`package-shape.test.mjs`、`check:docs`、`check:repo` | 全部 0 违规；卸载插件后 `<head>` 中无残留插件 `<style>` |
| **M1-02** | 三端平台安全区与双主题 | macOS（窗口化/全屏）、Windows（WCO 窗口化/全屏）、Linux（`1x` DPI）下切换浅色/深色与侧栏展开/折叠 | 无交通灯或窗口按钮遮挡、`1x` DPI 边框清晰可见、富文本邮件在深色模式下不出现黑字叠深底（或切换原始纸面后可读） |
| **M1-03** | 四档视口零溢出 | `1440×900`、`1280×800`、`1024×768`、`960×640` 下遍历全部 6 个子视图 | 任意视口 `scrollWidth <= clientWidth`；`1280×800` 下列表列宽 `276px`、阅读区占比 `>= 68%` |
| **M1-04** | 浮层关闭、焦点与 IME 保护 | 逐一打开文件夹/批量预设/优先级/同步/`?` 帮助浮层及邮件域搜索弹层；中文输入法输入测试 | 点击外部、`Esc`、切页签 100% 关闭；模态窗关闭后焦点准确回到触发钮；中文选词回车不误触发提交或单键快捷键 |
