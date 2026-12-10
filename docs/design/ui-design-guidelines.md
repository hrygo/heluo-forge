# 小原 Work 产品 UI 设计规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-032 |
| 文档名称 | 小原 Work 产品 UI 设计规范 |
| 版本 | V1.0.0 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-10 |
| 门禁 | 新增与存量含前端 UI 的包准入与整改时对照复核，并接入 `test/design-tokens.test.mjs` |

> 编制依据：基于仓库现行代码与设计基线提炼，统一 [产品品牌与员工体验规范](../architecture/product-brand-and-employee-experience.md)（CORP-DSH-ARCH-007）、[企业设置菜单统一与 Token 收敛详细设计](enterprise-menu-and-token-unification.md)（CORP-DSH-DESIGN-018）、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003）以及 `forge-devops`、`forge-gitee`、`forge-engineering`、`forge-skills-manager` 的前端实现与守卫实践。
>
> 关联文档：[文档总览](../README.md)、[逐模块设计索引](README.md)、[品牌视觉手册](../assets/branding/cyber-long/index.html)、[小原 Work 员工启用与首项任务旅程设计](employee-activation-journey.md)、[桌面壳详细设计](services/desktop-shell.md)。

## 1. 定位、命名唯一真源与架构红线

### 1.1 产品命名唯一真源

面向终端员工的产品正式名称统一收敛为 **`小原 Work`**，作为应用标题、侧栏品牌位、桌面安装器/快捷方式、启动恢复页、员工文档与对外物料的唯一真源：

| 场景 | 统一称谓 | 说明 |
|---|---|---|
| 产品正式名称（应用入口、侧栏、桌面壳、宣介） | **小原 Work** | 存量文档或界面中残留的「小芳办公」「小原办公」须随整改统一收口至「小原 Work」 |
| 对话内 AI 助手角色名 | **小原** | 首次欢迎语与对话提示中使用「小原」 |
| 工程项目与技术交付名 | **河洛 · Heluo Forge** | 仅用于立项、架构、仓库标识（`heluo-forge` / `@heluo/forge-*`），**严禁**出现在面向员工的界面文案中 |
| 产品子品牌（能力分区） | 小原代码 / 小原邮件 / 小原聊天 / 小原记忆 / 小原智囊 / 小原工坊 / 小原守护 | 沿用品牌资产清单的 3D 圆角方标与道具体系 |

### 1.2 适用范围与宿主边界

1. **桌面端唯一交付形态**：覆盖 macOS、Windows、银河麒麟、统信 UOS 上的带壳桌面应用（`services/forge-desktop`）以及运行于 DSH 宿主内的全部前端插件包。
2. **DSH 宿主零修改红线**：所有插件 UI 必须通过宿主正式 `ctx.slots` 注册挂载，**禁止**扫描、移动或改写宿主组件渲染的 DOM 节点，**禁止**覆写全局宿主布局或隐藏安全提示、审批与审计入口。
3. **单文件样式隔离与释放**：浏览器侧插件遵循 `CORP-DSH-ENG-003` P1 单 bundle 形态；注入 `<style data-plugin-css="@heluo/<pkg>/client.css">` 时必须使用包级唯一前缀（如 `.fdv-*`、`.dssm-*`、`.heluo-wb-*`），并通过 `ctx.effect` 返回显式清理函数在卸载时移除。
4. **一体双定位零耦合**：通用企业底座（`@heluo/forge-enterprise-bundle` / `@heluo/forge-enterprise`）的任何界面、Onboarding 步骤和诊断抽屉中，严禁出现研发工具名词（`DevOps`、`Gitee`、`dop`、`gh`、`CLI`、`Token`）。研发工具仅在加载研发套件（`@heluo/forge-engineering-bundle` / `@heluo/forge-engineering`）或对应研发插件后出现。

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

所有运行在 DSH 宿主内的插件样式，**禁止硬编码 Hex 色值（`#xxxxxx`）、原始 `rgb()`/`rgba()` 以及废弃的 `--dsw-static-*`、`--dsw-alias-brand-primary`、`--dsw-alias-label-primary-inverted`**。半透明浅底色与弱边框一律通过 `color-mix(in srgb, <token> <pct>%, transparent)` 从语义 Token 派生。

| 类别 | 必须使用的宿主 Token | 典型场景 |
|---|---|---|
| 文本层级 | `--dsw-alias-label-primary` / `--dsw-alias-label-secondary` / `--dsw-alias-label-tertiary` | 标题/正文、次级说明、占位符与元信息 |
| 反白前景 | `--dsw-alias-label-primary-foreground` | 主操作按钮内文字 |
| 背景与表面 | `--dsw-alias-settings-card-fill` / `--dsw-alias-bg-layer-1` / `--dsw-alias-bg-layer-2` | 设置卡片表面、输入框/浮层、嵌套子卡片与骨架屏 |
| 边框与分隔线 | `--dsw-alias-settings-card-stroke` / `--dsw-alias-border-l1` ~ `--dsw-alias-border-l4` | 卡片描边、hover 边框强调、`0.5px` 内部细分隔线 |
| 按钮交互 | `--dsw-alias-button-primary-fill` / `--dsw-alias-button-primary-hover` / `--dsw-alias-button-floating-hover` | 主按钮常态/悬停、次级/幽灵按钮悬停 |
| 语义状态 | `--dsw-alias-state-business-primary` / `--dsw-alias-state-success-primary` / `--dsw-alias-state-warn-primary` / `--dsw-alias-state-error-primary` / `--dsw-alias-state-idle-primary` | 焦点与强调、就绪通过、待处理/脏态警告、失败阻断、未检查 |

> 例外边界：`forge-brand` 中经品牌清单登记的 SVG/Canvas 品牌徽标与欢迎动效允许保留品牌源文件色值，但除品牌图形外的普通 UI 控件、背景与文字仍须严格遵守上述 Token 规则。

## 3. 字体、排版与空间度量（Metrics）

为避免各插件样式与留白漂移，组件内部禁止散落无语义裸数字，统一采用以下基础度量（参照 `forge-devops` 与 `forge-skills-manager` 标杆实现）：

### 3.1 字体栈与排版阶梯

- **UI 正文字体**：宿主内插件继承 `var(--dsw-font-s-14)`；独立桌面壳页使用 `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`。
- **等宽与数字对齐**：路径、命令、代码、版本号使用 `var(--dsw-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace)`；时间戳、毫秒超时、变更编号与计数统一启用 `font-variant-numeric: tabular-nums`。

| 层级 | 字号 / 行高 | 字重 | 用途 |
|---|---|---|---|
| 分区页标题 | `18px / 26px`（`var(--dsw-font-m-18)`） | `600` | 设置分区顶层标题（嵌入容器时不重复渲染） |
| 卡片主标题 | `15px–16px / 22px–24px` | `600` | 单张设置卡片或面板标题 |
| 表单标签 / 正文 | `13px–14px / 20px–21px` | 标签 `500` / 正文 `400` | 输入项标签、主要列表项、描述正文 |
| 辅助说明 / 状态行 | `12px / 18px` | `400`（状态强调 `500`） | 提示语、状态条、回执、诊断明细 |
| 状态徽章（Tag） | `11px / 16px` | `500` | 来源标记、状态词、版本号 |

### 3.2 布局、间距与圆角规范

| 维度 | 规范值 | 说明 |
|---|---|---|
| 设置区内容最大宽度 | `720px` | 保持单列高可读性，避免宽屏下表单拉得过长 |
| 主卡片内边距 / 卡片间距 | `14px 16px` / `12px–14px` | 嵌套子卡片 `10px 12px`，字段上下间距 `12px` |
| 控件标准高度 | 输入框 `34px`、主/标准按钮 `32px`、内联紧凑按钮 `26px`、状态行 `34px`、标签 `20px` | 同一行中对齐基准一致 |
| 边框粗细 | `0.5px` | 卡片描边、输入框边框与内部分隔线 |
| 圆角阶梯 | `--dsw-radius-xs`（4px）/ `-sm`（8px）/ `-md`（12px）/ `-lg` / `-xl`（16px） | 标签用 `xs`，小图标/代码块用 `sm`，按钮/输入框/提示条用 `md`，次级面板用 `lg`，主卡片用 `xl` |
| 容器响应式 | 根容器声明 `container-type: inline-size` | `@container (max-width: 519px)` 下标签与操作折行；`@container (min-width: 640px)` 下资源卡片列表允许切换为 2 列网格 |

## 4. 信息架构、导航槽位与图标

### 4.1 设置侧栏分区矩阵（硬约束）

依据 `CORP-DSH-DESIGN-018`，设置侧栏严格按 `order` 排序，新增企业分区须先评审并同步注册 `settings.section.icon`：

| `order` | 分区 `id` | 显示名称 | 出现条件 |
|---|---|---|---|
| `-10` | `forge-iam` | 企业账号 | 始终显示（纯通用视图，零研发项） |
| `0` | `general` | 通用设置 | DSH 内置 |
| `10` | `forge-models` | 企业模型 | 始终显示 |
| `15` | `plugins` | 内置插件 | DSH 内置 |
| `20` | `agent-presets` | Agent 预设 | DSH 内置 |
| `30` | `forge-engineering` | 企业研发工具 | 仅加载研发套件时显示，承载 DevOps（`order: 10`）与 Gitee（`order: 20`）子面板 |

### 4.2 全局入口、图标与插件展示层

- **员工身份卡**：侧栏左下角展示员工姓名/工号与企业登录状态，点击可导向「设置 → 企业账号」，不堆叠协议字段。
- **矢量描边图标**：设置分区图标、卡片头头像内图标、工具栏下拉箭头统一使用内联 SVG 描边图标（`stroke="currentColor"`、`strokeWidth: 1.8–1.9`、`fill="none"`），禁止混用不同风格的实心字符符号（如 `▾`）。
- **插件列表双底适配**：每个插件须在 `locale/zh.json` 与 `locale/en.json` 成对提供 `meta.title`（2–6 字功能名，总长 ≤ 12 字符，不用「企业/套件/引擎」填充词）、`meta.description`（一句、≤ 28 字，只写用途不写内部实现）与 `meta.detail`。浅色宿主表面（插件列表）统一使用清单登记的 `*-symbol-on-light` 变体，确保浅深双底对比度均 ≥ 3.4:1。

## 5. 核心组件、状态反馈与文案规范

### 5.1 交互设计三原则

1. **页面即状态，默认静默**：配置面板优先以只读态展示自动发现或继承的生效状态；仅当用户主动点击「改为手动 / 单独指定」或发生真实故障（账号冲突、明文风险、CLI 不可达）时才展开表单或醒目提示条。
2. **渐进式披露与去技术细节**：主界面只用自然语言说明「当前怎样、下一步做什么」，**禁止**在主视图、主提示第一行或普通状态词中暴露 `OIDC`、`Refresh Token`、`ENTERPRISE_STATIC_KEY`、`ENV_ALLOWLIST`、`OWNER_MISMATCH`、`persistentToken` 等内部实现词或错误枚举码；排查细节统一收拢进默认收起的 `<details>`「环境诊断」抽屉。
3. **高风险写入强护栏（C3 确认）**：发送邮件、推送分支、修改远端 Issue/状态、覆盖或清除凭据等操作，确认面须写明「将执行的动作、影响范围、数据来源/目标与确认人」，绝不弱化提示。

### 5.2 标准组件与四态规范

- **按钮三级体系**：
  - **主按钮（Primary）**：高 `32px`，每张卡片或弹窗底部最多 1 个主动作；无未保存变更（`!dirty`）或请求在途时必须禁用。
  - **次级描边按钮（Secondary）**：标准 `32px` / 内联紧凑 `26px`，用于「检查」「刷新」「改为手动」「取消」。
  - **文字按钮（Link / Summary）**：用于展开候选路径、切换详情或打开折叠诊断。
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

- **微动效时长与降级**：悬停与边框过渡 `100ms`，面板展开与状态切换 `160ms`，骨架屏呼吸 `1200ms`，统一使用 `var(--ds-ease-in-out)`。所有过渡和动画必须配套 `@media (prefers-reduced-motion: reduce)` 降级关闭。
- **键盘导航与焦点可见**：所有可交互控件保留 `:focus-visible` 焦点环（`2px solid var(--dsw-alias-state-business-primary)`）；下拉菜单与弹窗支持 `Escape` 收起与点击外部关闭；校验失败时自动将焦点移至首个非法输入项并设置 `aria-invalid="true"`。
- **中文输入法（IME）保护**：监听 `Enter` 触发提交或发送时，必须检查 `!event.isComposing`，严禁在中文候选词上屏时误提交表单或消息。
- **屏幕阅读器语义**：纯装饰图标必须带 `aria-hidden="true"`；异步状态行与回执区使用 `role="status" aria-live="polite"`；阻断性安全告警使用 `role="alert"`。

## 7. 工程门禁与存量插件统一整改清单

遵循 `CORP-DSH-ENG-003` P9（「每条要求都要有一条会失败的判据」），全仓所有含前端 UI 的包统一纳入本规范整改与 CI 自动化门禁（跟踪 [Issue #884](https://github.com/hrygo/heluo-forge/issues/884)）：

### 7.1 存量模块整改台账（2026-12-10 盘点）

| 模块 | 前端入口 | 当前 Token / 守卫状态 | 整改项 |
|---|---|---|---|
| `forge-engineering` | `packages/forge-engineering/client.js` | 已接入 `--dsw-*` 且已有 `design-tokens.test.mjs` | 复核命名「小原 Work」与度量一致性 |
| `forge-devops` | `packages/forge-devops/client.js` | 已接入 `--dsw-*` 且已有 `design-tokens.test.mjs` | 标杆参照；复核文案与最新度量口径 |
| `forge-gitee` | `packages/forge-gitee/client.js` | 已接入 `--dsw-*` 且已有 `design-tokens.test.mjs` | 复核文案、焦点环与 IME 保护 |
| `forge-devops-workbench` | `packages/forge-devops-workbench/client.js` | **缺守卫**；含 151 处硬编码浅色 Hex 与 17 处 `rgba()`（见 Issue #752） | 全面迁移至 `--dsw-*` + `color-mix()`，补齐深色模式与 `design-tokens.test.mjs` |
| `forge-iam` | `packages/forge-iam/client.js` | **缺 `design-tokens.test.mjs`** | 核查硬编码色值/圆角/字号，接入 `design-tokens.test.mjs` 并统一左下角身份卡样式与「小原 Work」称谓 |
| `forge-skills-manager` | `packages/forge-skills-manager/src/client.ts`、`nacos-styles.ts` | 已大量使用 `--dsw-*`，**缺 `design-tokens.test.mjs`** | 排查残留硬编码色值，补齐 `design-tokens.test.mjs` 与窄屏/深色验证 |
| `forge-experts` | `packages/forge-experts/client.js` | **缺 `design-tokens.test.mjs`** | 全面对齐 `--dsw-*` Token、四态骨架/空态/错误态与 `design-tokens.test.mjs` |
| `forge-xiaoyuan` | 小原 AI 助手通道前端 | **待核查并补齐守卫** | 对齐 `--dsw-*` Token、四态反馈与 `design-tokens.test.mjs` |
| `forge-brand` | `packages/forge-brand/client.js` | 品牌位与动效包，**缺 `design-tokens.test.mjs`** | 统一产品显示名至「小原 Work」，品牌图形外的 UI 控件接入 Token 并补齐守卫 |
| `forge-market` | `packages/forge-market/client.js` | 历史参考包，**缺 `design-tokens.test.mjs`** | 若继续随包发布则补齐 Token 守卫；若归档退役则在文档标注豁免 |
| `services/forge-desktop` | 桌面壳启动/恢复/托盘页 | 独立桌面壳页面 | 对齐 §2.1 双模式品牌色板、首帧一致主题与「小原 Work」称谓 |

### 7.2 自动化验收门禁与人工抽检

1. **Token 静态守卫（CI 必过）**：所有现役前端包配置 `test/design-tokens.test.mjs` 并纳入 `pnpm test`，强制校验核心 `--dsw-*` Token 覆盖，且正则断言零硬编码 Hex、零 `rgba()`（品牌资产白名单除外）、零废弃变量。
2. **双语与去技术细节守卫**：`zh` / `en` 字典键集 100% 一致；静态快照验证主视图不泄露内部错误码与协议实现词。
3. **发版前人工抽检清单**：
   - 浅色 + 深色双主题切换，无浅底白字、深底浅块或边框不可见问题；
   - 容器窄屏（`< 520px`）无横向滚动条、按钮挤压或文字重叠；
   - 中文输入法回车选词不误提交；键盘 Tab 遍历焦点环清晰可见；
   - 品牌称谓全链路统一为「小原 Work」。
