# 小原 Work 产品 UI 设计规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-036 |
| 文档名称 | 小原 Work 产品 UI 设计规范 |
| 版本 | V2.0.0 |
| 文档状态 | 生效 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 确认人 | 项目负责人（当前用户） |
| 确认日期 | 2026-12-29 |
| 确认事项 | 升级产品 UI 设计规范至 V2.0.0，对齐真实 DSH 圆角/控件尺寸/活跃 Token/字重 ≤500 与六类载体，并接入统一 UI 框架（CORP-DSH-DESIGN-043） |
| 适用范围 | 小原 Work 桌面壳与全部含浏览器侧 UI 的 `@heluo/forge-*` 插件 |
| 最后更新 | 2026-12-29 |
| 门禁 | 新增与存量含前端 UI 的包准入与整改时对照复核，并接入 `@heluo/forge-ui/testing` 与 `tests/ui-registry.test.mjs` |

> 编制依据：基于仓库现行代码与设计基线提炼，统一 [产品品牌与员工体验规范](../architecture/product-brand-and-employee-experience.md)（CORP-DSH-ARCH-007）、[插件统一 UI 框架与公共组件规范](plugin-ui-framework.md)（CORP-DSH-DESIGN-043）、[企业设置菜单统一与 Token 收敛详细设计](enterprise-menu-and-token-unification.md)（CORP-DSH-DESIGN-018）、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003）以及仓内 13 个带 UI 插件包的实证审计。
>
> 关联文档：[文档总览](../README.md)、[逐模块设计索引](README.md)、[品牌视觉手册](../assets/branding/cyber-long/index.html)、[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)、[桌面壳详细设计](services/desktop-shell.md)。

## 1. 定位、命名唯一真源与架构红线

### 1.1 产品命名唯一真源

面向终端员工的产品正式名称统一收敛为 **`小原 Work`**（纯英文环境为 `XiaoYuan Work`；中英之间固定一个半角空格、`Work` 首字母大写），作为应用标题、侧栏品牌位、桌面安装器/快捷方式、启动恢复页、员工文档与对外物料的唯一真源：

| 场景 | 统一称谓 | 说明 |
|---|---|---|
| 产品正式名称（应用入口、侧栏、桌面壳、宣介） | **小原 Work** | 存量受控文档或界面中残留的「小芳办公」「小原办公」须随整改统一收口至「小原 Work」；**豁免范围**：按仓库 `AGENTS.md §1` 品牌称谓隔离约定，**仅根 `README.md` 保留「小芳办公 / XiaoFang Work」**（严禁改回「小原 Work」，亦不得将「小芳办公」扩散至其他文档、代码或品牌资产）；历史演进类文档（`docs/plans/`、`docs/teamflow/`）保留当时称谓，不纳入改名收口 |
| 对话内 AI 助手角色名 | **小原** | 首次欢迎语与对话提示中使用「小原」 |
| 工程项目与技术交付名 | **河洛 · Heluo Forge** | 仅用于立项、架构、仓库标识（`heluo-forge` / `@heluo/forge-*`），**严禁**出现在面向员工的界面文案中 |
| 产品子品牌（能力分区） | 小原 Code / 小原邮件 / 小原聊天 / 小原记忆 / 小原智囊 / 小原工坊 / 小原守护 | 与 `CORP-DSH-ARCH-007` 及品牌资产清单 `manifest.json` 对齐，沿用 3D 圆角方标与道具体系 |

### 1.2 适用范围、UI 载体边界与宿主红线

1. **桌面端唯一交付形态**：覆盖 macOS、Windows、银河麒麟、统信 UOS 上的带壳桌面应用（`services/forge-desktop`）以及运行于 DSH 宿主内的全部前端插件包。
2. **DSH 宿主零修改红线**：所有插件 UI 必须通过宿主正式 `ctx.slots` 注册挂载，**禁止**扫描、移动或改写宿主组件渲染的 DOM 节点，**禁止**覆写全局宿主布局或隐藏安全提示、审批与审计入口。
3. **六类 UI 载体分层布局边界**（完整契约见 [插件统一 UI 框架 §3](plugin-ui-framework.md#3-六大原生-ui-载体surface-archetypes)）：
   - **S1 全幅主工作台**（`sidebar.panellist` + `main`）：`SplitWorkbench` / `CanvasWorkbench` 原型，不适用 `720px` 上限，须声明 `container-type: inline-size`、使用 `height: 100%; min-height: 0`（禁 `100vw`/`100vh`/`100dvh`）并消费 `--dsh-frame-top-clearance` / `--dsh-frame-leading-clearance` 避让平台窗口控制区；
   - **S2 右侧多页签停靠面板**（`sidebar.right.pane.tab` + `sidebarRightTabs`）：适配窄轨最低 `300px`，复用 `DockKit` 不自建第二条右侧栏；
   - **S3 设置分区与插件配置**（`settings.section`）：单列设置卡布局，内容区 `max-width: 720px`，强约束使用宿主 `--dsw-*` / `--fui-*` Token，在 `scripts/lib/ui-registry.mjs` 登记唯一 `order` 与配对图标；
   - **S4 对话轻交互入口**（`conversation.input.*` + `shell.overlay`）：分体胶囊 + 非阻塞 Pin 浮层（三档高度预算、零 DOM 爬虫、预填不自动发送）；
   - **S5 对话流内嵌卡片**：紧凑单列排版（`R16`）、零横向溢出；
   - **S6 应用级瞬态层与引导**（`shell.overlay` / `settings.onboarding`）与**独立桌面壳页**（`services/forge-desktop`）：全局 `Toast` 挂于 `shell.overlay` 避免随来源面板卸载消失；脱离宿主运行的桌面壳启动/恢复/登录页统一采用 §2.1 品牌双模式自有 CSS 变量与 `960×640` 最小窗口下限。
4. **单文件样式隔离与释放**：浏览器侧插件遵循 `CORP-DSH-ENG-003` P1 单 bundle 形态，须使用包级唯一类前缀（如 `.fdv-*`、`.fge-*`、`.dssm-*`、`.heluo-wb-*`）。样式注入支持两种规范方式：（a）向 `<head>` 注入 `<style data-plugin-css="@heluo/<pkg>/client.css">` 并通过 `ctx.effect` 返回显式清理函数在卸载时移除；（b）在 React 根组件内联渲染 `<style>` 随组件卸载自动释放（如 `@heluo/forge-plugin-devops`、`@heluo/forge-engineering-bundle`）。TypeScript 源码包（如 `@heluo/forge-plugin-skills-manager`）须同步维护 `src/` 与构建产物 `lib/client.js`，并配套 `test/build-output.test.mjs` 源码与产物一致性检查（`CORP-DSH-ENG-003` §3.1）。
5. **一体双定位零耦合**：通用企业底座（`@heluo/forge-enterprise-bundle`）的任何界面、Onboarding 步骤和诊断抽屉中，严禁出现研发工具名词（`DevOps`、`Gitee`、`dop`、`gh`、`CLI`、`Token`）。「使用统计」中的模型用量单位写作 `Token`，该用法不指登录凭据。研发工具仅在加载研发套件（`@heluo/forge-engineering-bundle`）或对应研发插件后出现。

## 2. 主题与色彩系统（Design Tokens）

### 2.1 品牌双模式基准色（桌面壳、启动页与独立物料）

默认主题为 `system`（跟随操作系统自动切换浅色/深色），桌面壳首帧与宿主内容页外观保持一致：

| 语义角色 | 浅色模式（瓷白藏蓝） | 深色模式（深渊石板） | 对比度与使用约束 |
|---|---|---|---|
| 主画布背景 | `#F4F8FC` | `#090E1A` | 桌面壳启动/恢复页、品牌展柜主底色 |
| 卡片与浮层底色 | `#FFFFFF` | `#111827` | 容器与浮层表面 |
| 主文本 | `#0E2A52` | `#F1F5F9` | 标题与高锐度正文 |
| 次级文本 | `#48607E` | `#94A3B8` | 说明、副标题、辅助元数据 |
| 交互主色 | `#2563EB` | `#2563EB` / `#3B82F6` | 在浅底 `#FFFFFF` 与暗底 `#090E1A` 上非文本对比度均须 ≥ 3:1 |
| 苍螭天青高光 | 仅渐变/图标深底使用 | `#00D2FE` | **严禁**将亮青 `#00F5FF` 用作浅底文字或正文链接 |

### 2.2 插件内强制宿主 Token 映射（零硬编码规则）

所有运行在 DSH 宿主内的插件样式，**禁止硬编码 Hex 色值（`#xxxxxx`）、原始 `rgb()`/`rgba()` 以及废弃/非标变量**：
- 废弃/伪造变量：`--dsw-static-*`、`--dsw-alias-brand-primary`、`--dsw-alias-label-primary-inverted`、`--dsw-alias-state-warning-primary`（须收敛至 `--dsw-alias-state-warn-primary`）、`--dsw-alias-border-subtle`（须收敛至 `--dsw-alias-border-l2` / `--dsw-alias-border-l4` 或 `--dsw-alias-settings-card-stroke`），以及 `--dsw-text-*`、`--dsw-bg-*`、`--dsw-accent`、`--dsw-success`、`--dsw-warning` 等不存在的自造名。
- 已核实活跃宿主 Token 白名单（可直接或经 `@heluo/forge-ui/tokens.css` 的 `--fui-*` 语义层消费）：含 `--dsw-alias-interactive-bg-hover`、`--dsw-alias-interactive-bg-active`、`--dsw-alias-bg-module-platform`、`--dsw-alias-card-fill`、`--dsw-alias-card-fill-hover`、`--dsw-alias-bg-skeleton`、`--dsw-alias-bg-mask-1` 与 `--dsw-elevation-panel|prominent|soft`。
- 双主题防塌陷与对比度：浅色模式下 `bg-base === layer-1 === layer-2 === #FFFFFF`，禁止直接依赖裸 `layer-1/2` 制造层次或骨架屏；`warn`/`success`/`tertiary` 文字在浅底须经 `color-mix(in srgb, <state>, var(--dsw-alias-label-primary))` 派生以满足 WCAG AA（`≥ 4.5:1`）；暗色投影禁用 `--dsw-alias-border-l4`（防白色晕圈），浮层统一采用 `border: 0` + `--dsw-elevation-*`。

半透明浅底色与弱边框一律通过 `color-mix(in srgb, <token> <pct>%, transparent)` 从语义 Token 派生。

| 类别 | 必须使用的宿主 Token | 典型场景 |
|---|---|---|
| 文本层级 | `--dsw-alias-label-primary` / `--dsw-alias-label-secondary` / `--dsw-alias-label-tertiary` | 标题/正文、次级说明、占位符与元信息 |
| 反白前景 | `--dsw-alias-label-primary-foreground` | 主操作按钮内文字 |
| 背景与表面 | `--dsw-alias-settings-card-fill` / `--dsw-alias-bg-layer-1` / `--dsw-alias-bg-layer-2` | 设置卡片表面、输入框/浮层、嵌套子卡片与骨架屏 |
| 边框与分隔线 | `--dsw-alias-settings-card-stroke` / `--dsw-alias-border-l1` ~ `--dsw-alias-border-l4` | 卡片描边、hover 边框强调、`0.5px` 内部细分隔线 |
| 按钮交互 | `--dsw-alias-button-primary-fill` / `--dsw-alias-button-primary-hover` / `--dsw-alias-button-floating-hover` | 主按钮常态/悬停、次级/幽灵按钮悬停 |
| 语义状态 | `--dsw-alias-state-business-primary` / `--dsw-alias-state-success-primary` / `--dsw-alias-state-warn-primary` / `--dsw-alias-state-error-primary` / `--dsw-alias-state-idle-primary` | 焦点与强调、就绪通过、待处理/脏态警告、失败阻断、未检查 |

> 白名单例外边界：`@heluo/forge-core-brand` 中经品牌清单登记的 SVG/Canvas 品牌徽标与欢迎动效，以及 `@heluo/forge-plugin-devops-workbench` 等经登记的品牌渐变常量块（如 `CYBER_LONG_GRADIENT_STOPS`），允许保留品牌源文件色值；但除受控品牌图形常量块外的普通 UI 控件、背景与文字仍须严格遵守上述 Token 规则，且在静态测试中须先显式剥离白名单常量块再断言其余代码零硬编码（见 §7.2）。

## 3. 字体、排版与空间度量（Metrics）

为避免各插件样式与留白漂移，组件内部禁止散落无语义裸数字，统一采用以下基础度量（参照 `@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee` 与 `@heluo/forge-plugin-skills-manager` 实践）：

### 3.1 字体栈与排版阶梯

- **UI 正文字体**：宿主内插件使用 `font: var(--dsw-font-s-14)`；独立桌面壳页使用 `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`。
- **CSS `font` 简写回退防坑**：`--dsw-font-s-14` 与 `--dsw-font-m-18` 为 CSS `font` 简写 Token。为其提供回退值时**必须**写出合法的 `<font-size>/<line-height> <font-family>`（例如 `font: var(--dsw-font-s-14, 14px/1.5 sans-serif)`），禁止仅写字号或字体族导致宿主变量缺失时整条 `font` 声明失效。
- **等宽与数字对齐**：路径、命令、代码、版本号使用 `var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)`；时间戳、毫秒超时、变更编号与计数统一启用 `font-variant-numeric: tabular-nums`。

| 层级 | 字号 / 行高 | 字重 | 用途 |
|---|---|---|---|
| 页面主标题 | `20px / 28px`（`var(--dsw-font-l-20)`） | `500` | 全幅工作台主标题 |
| 分区页标题 | `16px / 28px`（`var(--dsw-font-m-18)`） | `500` | 设置分区顶层标题（嵌入容器时不重复渲染） |
| 卡片 / 弹窗标题 | `14px–16px / 22px–24px`（`var(--dsw-font-base-strong-16)` / `s-strong-14`） | `500` | 单张设置卡片或面板标题（功能 UI 字重统一 `≤ 500`，仅 Markdown 正文区例外） |
| 正文 / 列表行 | `13px–14px / 20px–22px`（`var(--dsw-font-xs-13)` / `s-14`） | 标签 `500` / 正文 `400` | 输入项标签、主要列表项、描述正文 |
| 辅助说明 / 状态行 | `12px / 18px`（`var(--dsw-font-xxs-12)`） | `400`（状态强调 `500`） | 提示语、状态条、回执、诊断明细 |
| 状态徽章（Tag） | `11px / 14px`（`var(--dsw-font-xxxs-11)`） | `500` | 来源标记、状态词、版本号 |

### 3.2 布局、间距与圆角规范

| 维度 | 规范值 | 说明 |
|---|---|---|
| 设置区内容最大宽度 | `720px` | 仅适用于**设置分区**载体，保持单列高可读性；全幅工作台与融合视图按 §1.2 视口自适应 |
| 主卡片内边距 / 卡片间距 | `14px 16px` / `12px–14px` | 嵌套子卡片 `10px 12px`，字段上下间距 `12px` |
| 控件标准高度 | 标准按钮 `md: 36px`（`R12`）/ 高密度工具栏 `32px`（`R12`）/ 紧凑按钮 `sm: 28px`（`R8`）、输入框 `32px`（`R12`）、状态行 `34px`、标签 `20px` | 对齐 DSH `ui-primitives`，同一行中对齐基准一致 |
| 边框粗细与低 DPI 兜底 | `0.5px`（高 DPI 屏）/ `1x` 屏可读兜底；浮层 `border: 0` + `--dsw-elevation-*` | 卡片描边、输入框边框与内部分隔线优先 `0.5px`；在 Windows 100% DPI 或 Linux `1x` 屏下配合 `@media (max-resolution: 1.5dppx)` 回退至 `1px` 与 `--dsw-alias-border-l2`；浮层禁止叠中性边框 |
| 圆角阶梯（以宿主 Token 为准） | `--dsw-radius-xs`（回退 `4px`）/ `-sm`（回退 `8px`）/ `-md`（回退 `12px`）/ `-lg`（回退 `16px`）/ `-xl`（回退 `20px`）/ `-panel`（回退 `28px`） | 对齐 DSH 真实圆角表；所有 `50%`/`999px`/`9999px` 圆形与胶囊必须配对 `corner-shape: round` |
| 容器响应式与窄屏防溢出 | 根容器声明 `container-type: inline-size` | `@container (max-width: 519px)` 下标签与操作折行；`@container (min-width: 640px)` 下资源卡片列表允许切换为 2 列网格。所有 Flex / Grid 子项默认设置 `min-width: 0`，长路径、命令与 URL 使用 `overflow-wrap: anywhere`，严禁窄容器出现横向溢出 |

## 4. 信息架构、导航槽位与图标

### 4.1 设置侧栏分区矩阵（硬约束）

依据 `CORP-DSH-DESIGN-018`，设置侧栏严格按 `order` 排序；新增企业分区须先评审并同步注册 `settings.section.icon`，避免槽位撞号：

| `order` | 分区 `id` | 显示名称 | 归属与出现条件 |
|---|---|---|---|
| `-10` | `forge-iam` | 企业账号 | `@heluo/forge-core-iam`，始终显示（纯通用视图，零研发项） |
| `-5` | `forge-my-stats` | 使用统计 | 仅隔离预览，头像菜单可直达 |
| `0` | `general` | 通用设置 | DSH 内置 |
| `10` | `forge-models` | 企业模型 | `@heluo/forge-core-iam`，始终显示 |
| `15` | `plugins` | 内置插件 | DSH 内置 |
| `20` | `agent-presets` | Agent 预设 | DSH 内置 |
| `25` | `skills-manager` | 技能管理 | `@heluo/forge-plugin-skills-manager` |
| `26` | `forge-experts` | 专家智能体 | `@heluo/forge-plugin-experts`（配对 `settings.section.icon`） |
| `29` | `devops-readiness` | 研发环境就绪 | `@heluo/forge-plugin-devops` 无研发容器时的独立回退槽位 |
| `30` | `forge-engineering` | 企业研发工具 | `@heluo/forge-engineering-bundle`，仅加载研发套件时显示，承载 DevOps（`order: 10`）与 Gitee（`order: 20`）子面板 |
| `50` | `gitee` | Gitee | `@heluo/forge-plugin-gitee` 无研发容器时的独立回退槽位 |
| `55` | `xiaoyuan` | 小原AI助手 | `@heluo/forge-plugin-xiaoyuan` |
| `56` | `forge-docs` | 云文档 | `@heluo/forge-plugin-wps` |
| `58` | `forge-mail` | 小原邮件 | `@heluo/forge-plugin-mail` |
| `60` | `devops` | 企业 DevOps | `@heluo/forge-plugin-devops` 无研发容器时的独立回退槽位 |

### 4.2 全局入口、图标与插件展示层

- **员工身份卡**：侧栏左下角展示员工姓名/工号与企业登录状态，点击可导向「设置 → 企业账号」，不堆叠协议字段。
- **矢量描边图标**：设置分区图标、卡片头头像内图标、工具栏下拉箭头统一使用内联 SVG 描边图标（`stroke="currentColor"`、`strokeWidth: 1.5–1.9`、`fill="none"`），禁止混用不同风格的实心字符符号（如 `▾`）。
- **插件列表双底适配与元数据文案**：每个插件须在 `locale/zh.json` 与 `locale/en.json` 成对提供 `meta.title`（2–6 字功能名，总长 ≤ 12 字符，功能型插件不用「企业/套件/引擎」填充词；组合底座/套件包如 `@heluo/forge-enterprise-bundle`「企业底座」、 `@heluo/forge-engineering-bundle`「研发套件」按组合包定位豁免）、`meta.description`（一句、≤ 28 字，只写用途不写内部实现或系统缩写；存量超标项纳入 Issue #884 整改）与 `meta.detail`。浅色宿主表面（插件列表）统一使用清单登记的 `*-symbol-on-light` 变体，确保浅深双底对比度均 ≥ 3.4:1。

## 5. 核心组件、状态反馈与文案规范

### 5.1 交互设计三原则

1. **页面即状态，默认静默**：配置面板优先以只读态展示自动发现或继承的生效状态；仅当用户主动点击「改为手动 / 单独指定」或发生真实故障（账号冲突、明文风险、CLI 不可达）时才展开表单或醒目提示条。
2. **渐进式披露与去技术细节**：主界面只用自然语言说明「当前怎样、下一步做什么」，**禁止**在主视图、主提示第一行或普通状态词中暴露 `OIDC`、`Refresh Token`、`ENTERPRISE_STATIC_KEY`、`ENV_ALLOWLIST`、`OWNER_MISMATCH`、`persistentToken` 等内部实现词或错误枚举码；排查细节统一收拢进默认收起的 `<details>`「环境诊断」抽屉。
3. **高风险写入强护栏（C3 确认）**：发送邮件、推送分支、修改远端 Issue/状态、覆盖或清除凭据等操作，确认面须写明「将执行的动作、影响范围、数据来源/目标与确认人」，绝不弱化提示，且**不得**通过默认高亮主按钮或默认回车提交诱导误触确认。

### 5.2 标准组件与四态规范

- **按钮三级体系**：
  - **主按钮（Primary）**：高 `32px`，每张卡片或弹窗底部最多 1 个主动作；无未保存变更（`!dirty`）或请求在途时必须禁用。
  - **次级描边按钮（Secondary）**：标准 `32px` / 内联紧凑 `26px`，用于「检查」「刷新」「改为手动」「取消」。
  - **文字按钮（Link / Summary）**：用于展开候选路径、切换详情或打开折叠诊断。
- **只读配置输入框**：只读展示的路径、命令、端点或凭据摘要输入框优先使用 `readOnly`（允许聚焦、选中与复制）而非 `disabled`（对齐 `@heluo/forge-plugin-devops` / `@heluo/forge-plugin-gitee` 实践）。
- **标签与状态行色调映射**：
  - `ok`（成功/已验证/自动发现）：`--dsw-alias-state-success-primary`
  - `accent`（当前生效/手动覆盖）：`--dsw-alias-state-business-primary`
  - `warn`（未找到/待处理/脏态未保存/账号不匹配）：`--dsw-alias-state-warn-primary`
  - `error`（阻断错误/不可达）：`--dsw-alias-state-error-primary`
  - `quiet`（默认/继承/未执行）：`--dsw-alias-label-secondary`
- **四态完备（所有异步视图必填）**：
  - **加载态**：使用与真实内容结构同构的骨架屏，防止加载完成时页面跳动。
  - **空态**：`0.5px dashed` 边框居中展示标题、简短原因与可行下一步动作。
  - **错误态**：单一错误读取口解析错误码（`CORP-DSH-ENG-003` P5），严禁把未知代码异常伪装成业务失败；失败时不清空用户已填草稿。
  - **并发与回执**：写操作必须串行防重（提交中锁定按钮）；结果不确定时保持待确认并 fail-closed，**严禁假报成功**。

## 6. 动效、键盘与无障碍规范

- **微动效时长与作用域降级**：悬停与边框过渡 `100ms`，面板展开与状态切换 `160ms`，骨架屏呼吸 `1200ms`，统一使用 `var(--ds-ease-in-out)`。所有过渡和动画必须配套 `@media (prefers-reduced-motion: reduce)` 降级关闭，且该媒体查询**必须限定作用在插件根类作用域内**（如 `.fdv-root *` 或具体插件类），**严禁**裸写全局 `*` 规则污染 DSH 宿主。
- **键盘导航、焦点环与弹窗焦点管理**：
  - 所有可交互控件保留 `:focus-visible` 焦点环（`outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-alias-state-business-primary)`，配合 `outline-offset: 2px` 或文本链接 `1px`）；
  - 下拉菜单与弹窗支持 `Escape` 收起与点击外部关闭；校验失败时自动将焦点移至首个非法输入项并设置 `aria-invalid="true"`；
  - 模态弹窗与抽屉须声明 `role="dialog" aria-modal="true"`，打开时将焦点移入容器内首个可聚焦控件，关闭时将焦点还原至触发按钮，并阻止背景遮罩点击穿透。
- **中文输入法（IME）保护**：监听 `Enter` 触发提交或发送时，必须检查 `!event.isComposing`，严禁在中文候选词上屏时误提交表单或消息。
- **屏幕阅读器语义**：纯装饰图标必须带 `aria-hidden="true"`；异步状态行与回执区使用 `role="status" aria-live="polite"`；阻断性安全告警使用 `role="alert"`。

## 7. 工程门禁与准入治理

遵循 `CORP-DSH-ENG-003` P9（「每条要求都要有一条会失败的判据」），全仓所有含前端 UI 的包统一按本规范执行准入复核与 CI 自动化门禁。逐包阶段性整改状态、存量计数与排期统一由 [Issue #884](https://github.com/hrygo/heluo-forge/issues/884) 及各模块验证记录动态跟踪，本长期规范正文不维护静态逐包快照。

### 7.1 适用模块分类与准入范围

| 类别 | 现行仓库路径（#670 命名体系） | 门禁要求 |
|---|---|---|
| 宿主内标准插件（单 JS 产物） | `packages/forge-engineering-bundle`、`packages/forge-plugin-devops`、`packages/forge-plugin-gitee`、`packages/forge-core-iam`、`packages/forge-plugin-experts`、`packages/forge-plugin-xiaoyuan` | 强制接入 `test/design-tokens.test.mjs`，全量遵守 `--dsw-*` 映射、四态、无障碍与 IME 保护 |
| 宿主内 TypeScript 编译型插件 | `packages/forge-plugin-skills-manager`（`src/client.ts`、`src/nacos-styles.ts` → `lib/client.js`） | `test/design-tokens.test.mjs` 同时覆盖源码与构建产物，并配套 `test/build-output.test.mjs` 保证源与产物一致 |
| 含品牌资产白名单包 | `packages/forge-core-brand`、`packages/forge-plugin-devops-workbench` | 品牌图形/渐变常量块经白名单显式剥离后，其余所有 UI 样式强制零硬编码并通过 `test/design-tokens.test.mjs` |
| 历史参考包 | `packages/forge-plugin-market` | 若继续随包发布则补齐 `test/design-tokens.test.mjs`；若归档退役则在模块文档标注豁免 |
| 独立桌面壳页面 | `services/forge-desktop` | 对齐 §2.1 双模式品牌自有 CSS 变量、无边框安全区与 `960×640` 窗口下限，不依赖 `--dsw-*` |

### 7.2 自动化验收门禁与人工抽检

1. **Token 静态守卫（CI 必过）**：所有现役宿主内前端包配置 `test/design-tokens.test.mjs` 并纳入 `pnpm test`：
   - 校验核心 `--dsw-*` Token 覆盖；
   - 存在品牌资产白名单常量块（如 `CYBER_LONG_GRADIENT_STOPS`）时，测试须先显式剥离指定白名单常量块（参照 `packages/forge-plugin-devops-workbench/test/design-tokens.test.mjs`），再对剩余样式/代码正则断言零硬编码 Hex、零 `rgb()`/`rgba()` 与零废弃/非标变量（校验须剥离注释或限定样式区域，避免将注释中的 Issue 编号如 `#406` 误判为 Hex）；
   - `services/forge-desktop` 独立页面须在测试中校验 §2.1 双模式自有 CSS 变量与 `prefers-color-scheme` 主题分支，确保首帧无白屏/暗块闪跳。
2. **双语与去技术细节守卫**：`zh` / `en` 字典键集 100% 一致；静态快照测试断言主视图可见文案（不含默认折叠的 `<details>` 诊断抽屉）不出现技术黑名单词（`OIDC`、`Refresh Token`、`ENTERPRISE_STATIC_KEY`、`ENV_ALLOWLIST`、`OWNER_MISMATCH`、`persistentToken` 等内部实现词与枚举码）。
3. **发版前人工抽检清单**：
   - 浅色 + 深色双主题切换，无浅底白字、深底浅块或 `1x` 屏边框不可见问题；
   - 设置分区窄容器（`< 520px`）及全幅工作台/融合视图在宿主侧栏展开态下均无横向滚动条、按钮挤压或文字重叠；
   - 中文输入法回车选词不误提交；键盘 Tab 遍历焦点环清晰可见；弹窗打开/关闭焦点流转正常；
   - 品牌称谓全链路统一为「小原 Work」（根 `README.md` 按 `AGENTS.md §1` 豁免）。
