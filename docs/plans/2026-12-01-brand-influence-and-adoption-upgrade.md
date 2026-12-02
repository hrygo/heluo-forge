# 河洛 · Heluo Forge 品牌影响力、产品格调与用户接受度升级实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-032 |
| 文档名称 | 河洛 · Heluo Forge 品牌影响力、产品格调与用户接受度升级实施方案 |
| 版本 | V0.3.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（Agent 代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-02 |
| 门禁 | W0 已过 → W1 已落代码/资产 → W2（1 已交付，4 待真机截图） → W3 文档与清单就绪（待真机实测）。「小原」员工入口按启动 UX 方案 §1.1 验收 |

> 编制依据：2026-12-01 核验仓库现状（[根 README](../../README.md)、[产品手册](../product-manual.md)、[品牌与外观详细设计](../design/plugins/forge-brand.md)、[品牌全景页](../assets/branding/cyber-long/index.html)、[品牌生图规范](../assets/branding/prompts.md)、[品牌资产清单](../assets/branding/cyber-long/manifest.json)，以及 `packages/forge-brand/`、`packages/forge-iam/`、`services/forge-desktop/`、`scripts/release-delivery.mjs` 源码）与 2025–2026 年企业 AI 研发平台及智能个人助理最佳实践调研；并记录负责人于 2026-12-01 确认采用四项推荐品牌决策（UI 与日常主称谓「河洛」、正式抬头「河洛 · Heluo Forge」并取消客户端「企业版」后缀；视觉主调「精密藏蓝 + 瓷白/深石板双模式」；Slogan 方案 A；按 P0→P1→P2 分波次落地）。2026-12-02 负责人确认员工入口统一称「小原」，执行范围与验收见[启动 UX 实施方案 §1.1](2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原员工入口统一实施方案)。**未验项**：所有真机浅/深双模式渲染、企业内网 IAM 回调实测、银河麒麟 Web 应用窗口实机体验与 800 人试点口碑指标均待对应门禁实测，本方案落盘不构成生产就绪声明。
>
> 关联文档：[需求与场景基线](../requirements/requirements-baseline.md)、[总体架构设计](../architecture/platform-architecture.md)、[逐模块设计索引](../design/README.md)、[推广实施方案](rollout-plan.md)、[桌面端成套打包工作计划](2026-11-19-desktop-bundle-packaging.md)。

---

## 1. 结论与已确认品牌决策

本方案旨在将河洛（Heluo Forge）从“架构严谨但偏工程运维感”的内部技术方案，升级为**高格调、有辨识度、兼顾全员日常办公与研发专业场景的企业智能工作台品牌**，并围绕 3 部门 800 人一期试点打通“首次印象 → 首次获得价值 → 团队口碑自传播”的采纳闭环。

负责人于 **2026-12-01** 确认品牌升级的四项核心决策。员工入口称谓按 **2026-12-02** 确认的口径执行。

1. **主称谓与双核定位**。员工安装、打开应用、登录和发起任务时统一看到「**小原**」。立项、架构和工程交付使用「**河洛 · Heluo Forge**」。项目保留「**智能个人助理 × 企业级智能研发**」定位。
2. **视觉主调定调**：从早期高饱和暗黑霓虹风升级为**精密藏蓝 + 瓷白/深石板双模式**（以[产品蓝图](../assets/product-blueprint.svg)与[价值主张矩阵](../assets/value-proposition-matrix.svg)的克制美学为锚点）；电光霓虹青 `#00F5FF` 降级为暗底苍螭徽标高光与克制微点缀，禁止用于浅底正文或大面积荧光光晕。
3. **品牌核心 Slogan（方案 A）**：**河出龙图，智启新工**；现代白话副句：**一个懂你、守界、陪你长期沉淀的企业智能工作台**。
4. **分波次落地策略**：按 **Wave 0（契约与兼容对齐）→ Wave 1 / P0（触点去穿帮与门面升级）→ Wave 2 / P1（视觉族谱齐套与宣介闭环）→ Wave 3 / P2（试点黄金路径与口碑飞轮）** 渐进实施，优先交付低成本、高感知的用户触点改进。

**硬边界（不可突破）**：

- 严格遵守“不修改、不 fork DSH 宿主本体”工程底线，所有界面品牌接管均经公开插件槽位或自有桌面壳页面完成。
- 不做对外白标多租户发行；不隐藏、不弱化或美化歪曲任何安全提示、高风险人工确认（C3）与审计入口。
- 对外与对内宣介坚持事实纪律：本地预览、模拟环境与规划草案须与真实企业联调清晰区分，以成熟度徽章显式标注，不虚标生产能力。

---

## 2. 范围、非目标与现状基线

### 2.1 范围与非目标

- **范围**：
  1. 品牌命名、定位口径、文化母题与《河洛产品语气与文案规范（Voice & Tone）》落地。
  2. 精密藏蓝双模式色板、双模式字标/锁标修复，以及全插件苍螭图标族谱补齐与退役清理。
  3. 桌面壳引导页（`status.html`）、Web/桌面品牌接管（`forge-brand/client.js`）、企业登录回调与向导（`forge-iam`）等高频触点体验升级。
  4. [根 README](../../README.md)、[产品手册](../product-manual.md) 叙事重构及一页纸赋能资产沉淀。
  5. 面向 3 部门 800 人试点的 Day-1 黄金路径、麒麟终端质感拉平与内部口碑运营机制。
- **非目标**：
  1. 不修改 DSH 上游内核或侵入式改写宿主内置组件结构。
  2. 不引入需要额外商业授权的第三方自定义字体文件（沿用平台原生无衬线系统字体栈）。
  3. 不增加启动页复杂动画或重型视频加载，不牺牲首启速度。
  4. 不按部门拆分子品牌或开放员工自定义替换产品 Logo。
  5. 不因品牌文案温和化而改变既有的 OAuth 2.1 + PKCE、fail-closed、只读基线与策略审计契约。

### 2.2 现状实测折损点基线

2026-12-01 对仓库源码、视觉资产与宣介文档的实测核查识别出以下 5 类核心折损点：

| 类别 | 现状实测证据与涉及路径 | 对品牌格调与接受度的影响 |
|---|---|---|
| **定位口径与锁标副标滞后** | [根 README](../../README.md) 主打「企业级智能研发平台 × 智能个人助理」（研发在前），[产品手册](../product-manual.md) 写「以智能个人助理为核心，智能研发是特化场景」（助理在前）；主视觉锁标 `docs/assets/branding/cyber-long/primary/lockup-horizontal.png` 与 `wordmark-color.svg` 副标仍只写「企业级智能研发平台」 | 非研发岗位员工第一眼易误判为“纯研发工具”，难以建立全员工作台心智；材料间存在认知落差 |
| **三套视觉语言割裂与浅底失效** | 品牌全景页 `cyber-long/index.html` 采用 `#070C16` + `#00F5FF` 霓虹风；蓝图与价值矩阵 SVG 采用瓷白 `#F4F8FC` + 藏蓝 `#003584` 编辑风；`packages/forge-brand/src/config.mjs` 使用 `#2563eb`。<br>同时 `primary/wordmark-color.svg` 中文“河洛”填色 `#FFFFFF`（浅底不可见），`lockup-horizontal.png` 白底配 `#00F5FF` 对比度不足 | 视觉气质不统一；浅色背景展示直接失效；霓虹风偏重极客/游戏感，缺少企业日常工作台的沉静与精密感 |
| **命名冗长与宿主名称“穿帮”** | 名称在「河洛」「河洛 · Heluo Forge」「河洛 Forge 企业版」「河洛 Forge」间混用；`packages/forge-iam/src/routes.mjs` 与 `packages/forge-iam/client.js` 在 OAuth 回调页和认证向导中直接向员工展示「返回 DeepSeek Harness」「DeepSeek Harness 不收集或存储您的企业账号密码」 | 「企业版」后缀带有售卖感与 IT 强推感；普通员工在首次登录即看到陌生的底层宿主名，产生割裂感并削弱信任 |
| **图标族谱断层与首启页运维味重** | `forge-skills-manager`、`forge-gateway`、`forge-market`、`forge-credentials-keychain` 缺 `icon.svg`；`forge-devops-workbench` 使用「蓝橙小火箭图标」脱离苍螭家族；`forge-engineering` 借用 `forge-cli`；已退役的 `forge-sdd` 仍占着 `prompts.md` 与 `manifest.json` 主展示位。<br>桌面壳 `services/forge-desktop/resources/status.html` 硬编码 `color-scheme: dark`，仅有纯文字渐变标志，无苍螭主标与步骤进度感 | 套件工艺参差不齐；首启瞬间偏像 IT 安装脚本，缺乏“迎宾仪式感”与完成预期 |
| **叙事重架构防御、轻员工首胜** | [根 README](../../README.md) 开篇即进入长篇抗周期理论与 8 行矩阵，缺乏 15 秒具象场景共鸣与实景界面锚点；首启向导收尾缺少“现在就能做什么”的引导入口 | 极易打动 CTO 与架构师，但一线员工体感门槛偏高，难以在首周自发形成高频留存 |

### 2.3 2025–2026 行业最佳实践对标映射

| 标杆实践维度 | 核心规律 | 向河洛的转化动作 |
|---|---|---|
| **消费级工艺 × CISO 级信任**（Linear / Raycast / Cursor 范式） | 高格调 UI 工艺本身就是工程水准的强信号；绝不因“企业合规”牺牲美观与响应质感 | 以瓷白藏蓝/深石板精密美学统一门面，把安全承诺温和嵌入精致界面，消除“后台工具感” |
| **品牌锚定工作流而非模型**（Workflow over Model） | 用户对模型参数宣传免疫，真正粘性来自“工作脉络不断档”的确定性体验 | 将“难衰减事实 + 开放标准”翻译为员工语言：模型升级、宿主迭代，你的积累始终增值 |
| **情境信任与透明护栏**（Situational Trust） | 企业 AI 弃用多因黑盒恐惧；需显性告知数据边界、保留人工拍板权并支持来源溯源 | 打造“透明护栏”微标识与以“你”为主语的确认文案，让合规边界转化为员工安全感 |
| **IDP 黄金路径与产品化运营**（Platform Engineering） | 首周 10 分钟首次价值（TTFV）决定留存；靠种子用户口碑优于行政强推 | 建立研发/办公 Day-1 黄金路径、部门“河洛共创官”与《河洛双周志》节奏 |

---

## 3. 品牌顶层规范（实施真源）

### 3.1 命名与定位矩阵

| 触点场景 | 标准中文/英文表达 | 规范说明 |
|---|---|---|
| **员工入口与界面** | `小原` | 用于侧栏、窗口、托盘、启动与恢复页面、浏览器标题与安装名、登录回执和应用内向导。企业 IM 入口随实际联调启用 |
| **首次欢迎** | `你好，我是小原，你的 AI 助手。` | 应用内 IAM 向导展示 |
| **立项、架构和工程交付** | `河洛 · Heluo Forge` | 工程项目名保持固定写法 |
| **核心副定位** | `智能个人助理 × 企业级智能研发`（短句：`你的企业智能工作台`） | 研发与日常一体融通，对外沟通以“员工工作台”为主语 |
| **品牌 Slogan** | `河出龙图，智启新工` / `一个懂你、守界、陪你长期沉淀的企业智能工作台` | 用于 README Hero、产品手册扉页、宣介一页纸与设计语言手册 |
| **应用内部标识符与包命名空间** | `heluo-forge` / `@heluo/forge-*` / `heluo-desktop` | 工程标识、npm 作用域与 profile 名保持不变，避免破坏已有存储路径 |
| **员工安装指引与系统入口** | `小原` | 称谓覆盖安装说明、Windows 快捷方式和安装列表、macOS 应用展示名及 Linux 桌面入口。NSIS 原生向导页眉使用 `productName`。兼容性按启动 UX 实施方案 §1.1 验收 |

### 3.2 品牌文化母题与《河洛产品语气与文案规范》

- **文化母题阐释（用于宣介与设计语言手册，点到为止、不玄虚）**：「河出图，洛出书」象征秩序、结构与知识传承；「河洛苍螭」象征蓄势而出、收放自如的精密智能体。两者合一，代表河洛既拥有面向未知任务的推演与执行张力，又严守企业秩序、权限分寸与人机边界。
- **四项产品语气原则（Voice & Tone）**：
  1. **克制自信**：不用空洞形容词（如“颠覆、最强、全自动赋能”），用精准动词与可验证事实说话。
  2. **以“你”为主语**：站在使用者的工作桌面视角表达，需要确认时，说明“小原将执行什么、影响哪些内容”。
  3. **透明有界**：明确说明“读什么、不存什么、由谁拍板、依据从哪来”，让边界感带来心理安全感。
  4. **报错即指引**：不向普通用户抛裸错误码或底层架构术语；先给一句人话结论和下一步动作，技术错误码与日志路径折叠或置底呈现。

**2026-12-01 高频触点文案基线**

表中「河洛」是 Wave 0 和 Wave 1 当时的员工显示名。当前员工触点按[启动 UX 实施方案 §1.1](2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原员工入口统一实施方案)统一为「小原」。Web 的 `brand.productName` 与 `brand.footerText` 分别为「小原」与「小原 · 企业专属安全工作空间」。

| 触点位置 | 现状原文 | 升级后标准文案 |
|---|---|---|
| `@heluo/forge-brand` `productName` 默认值 | `河洛 Forge 企业版` | `河洛`（`document.title` 可为 `河洛 · 企业智能工作台` 或 `河洛`） |
| `@heluo/forge-brand` `footerText` 默认值 | `企业内部使用` | `河洛 · 企业专属安全工作空间` |
| `@heluo/forge-iam` OAuth 回调页引导（`routes.mjs`） | `登录完成，请关闭此页面，返回 DeepSeek Harness 继续操作。` | `身份已核验，可关闭此页并返回河洛继续工作。` |
| `@heluo/forge-iam` OAuth 回调页区块标题（`routes.mjs`） | `返回 DeepSeek Harness` | `返回河洛工作台` |
| `@heluo/forge-iam` 登录安全说明（`client.js`） | `授权全程在系统默认安全浏览器中进行，DeepSeek Harness 不收集或存储您的企业账号密码。` | `全程经企业统一认证安全完成，河洛不接触、不保存你的账号密码。` |
| `@heluo/forge-iam` 凭据保存未知提示（`client.js`） | `保存结果未确认，服务端仍可能完成。请勿重复操作，关闭并重启 DeepSeek Harness 后核查当前状态。` | `保存结果暂未确认，服务端可能已处理完成。请勿重复提交，重启河洛后核查当前状态。` |
| 桌面壳退出确认（`lifecycle.mjs`） | `退出会中断正在运行的任务。确定退出「河洛 Forge 企业版」吗？` | `退出会中断正在进行的任务。确定退出河洛吗？` |
| 桌面壳首启状态页（`status.html`） | `正在初始化企业配置` / `首次启动需要完成企业插件安装，请稍候。` | `正在为你准备河洛工作台` / `正在同步企业能力与安全环境，片刻即好。` |
| 桌面壳首启页页脚（`status.html`） | `企业内部使用 · 河洛 Forge 企业版` | `河洛 · 企业专属安全工作空间` |

### 3.3 视觉与色彩令牌规范（精密藏蓝双模式）

公开员工入口沿用现有苍螭主标。小原静态头像和欢迎动效限企业私版制品，纳入制品前须取得分发授权。

项目视觉采用**双模式精密色板**，保证在浅色（瓷白纸张感）与暗色（深石板沉静感）下同时具备高级感与 WCAG 对比度合规（品牌交互主色在 `#FFFFFF` 与 `#090E1A` 双底均保持 $\ge 3:1$ 非文本对比度）：

| 语义角色 | 浅色模式（Light） | 暗色模式（Dark） | 使用约束 |
|---|---|---|---|
| **画布背景 Base** | `#F4F8FC` / `#F8FAFC` | `#090E1A` | 禁止使用纯黑 `#000000` 或刺眼纯白大背景叠加荧光 |
| **卡片层 Surface** | `#FFFFFF`（描边 `#D7E3F0`） | `#111827`（描边 `rgba(148,163,184,0.18)`） | 克制微投影，不用大范围外发光 |
| **品牌锚定深蓝 Navy** | `#003584` | `#1D4ED8` | 用于浅底主标题、徽章锚点、主标深部渐变 |
| **交互主色 Accent** | `#2563EB` | `#3B82F6` / `#2563EB` | `@heluo/forge-brand` `accent` 默认保持 `#2563EB`，经双底 $\ge 3:1$ 门槛校验 |
| **主文本 Primary Ink** | `#0E2A52` | `#F1F5F9` | 确保中文小字号在 Windows/麒麟屏幕清晰锐利 |
| **次级文本 Muted Ink** | `#48607E` | `#94A3B8` | 用于副标题、说明、页脚与路径信息 |
| **苍螭微光点缀 Highlight** | `#0099CC`（克制天青） | `#00D2FE` → `#00F5FF` | **仅限**苍螭 SVG 渐变高光与暗底极细状态指示，严禁作为浅底文字色 |

**字标、锁标与图标族谱规范**：

1. **双模式主字标与锁标**：产出四套核心锁标文件（均包含 SVG 与高分 PNG）：
   - `wordmark-light.svg`（用于浅底：中文「河洛」为 `#0E2A52`，`HELUO FORGE` 为 `#003584`，副标 `#48607E`）
   - `wordmark-dark.svg`（用于暗底：中文「河洛」为 `#FFFFFF`，`HELUO FORGE` 为 `#00D2FE`，副标 `#94A3B8`）
   - `lockup-horizontal-light.svg` 与 `lockup-horizontal-dark.svg`（统一副标为 `智能个人助理 × 企业级智能研发 · HELUO FORGE`）
2. **苍螭图标族谱齐套与归档清单**：
   - **归档退役**：`forge-sdd`（阶梯升腾）移出[品牌全景页](../assets/branding/cyber-long/index.html)现役展示区与[生图规范](../assets/branding/prompts.md)现役列表，标记「已退役归档」。
   - **替换异类**：`forge-devops-workbench` 替换当前脱离家族的「蓝橙小火箭」，新设苍螭变体「**玄螭中枢 / 龙驭工坊**」。
   - **补齐空缺**：
     - `forge-skills-manager`：新设变体「**藏卷衔珠**」（苍螭环抱知识卷轴/方印，象征 Skill 策展与沉淀）。
     - `forge-engineering`：新设变体「**玄螭矩尺**」（研发套件母徽标，不再与 CLI 共用）。
     - `forge-experts`：按苍螭家族流线统一为「**群螭协鸣**」（保持 G2 曲率连续性与电光蓝青矩阵，替代风格偏离）。
     - `forge-gateway`：按 [prompts.md](../assets/branding/prompts.md) 已有「四向汇流」落盘为 `packages/forge-gateway/icon.svg`（需先核对包内结构允许）。
     - `forge-hindsight`（规划/设计态）：预留「**回澜溯影**」变体规范（苍螭回首叠影，象征个人长期记忆）。

---

## 4. 分波次实施计划与逐文件改动清单（W0 → W3）

W0 与 W1 的工作清单保留 2026-12-01 的命名基线。当前员工显示名、首次欢迎语和两端升级验收以[启动 UX 实施方案 §1.1](2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原员工入口统一实施方案)为准。

### 4.1 Wave 0：设计契约对齐与兼容性前置评估（1–2 天）

| 步骤 | 动作与目标文件 | 验收输出 |
|---|---|---|
| W0-1 | 修订 [品牌与外观详细设计](../design/plugins/forge-brand.md)：将默认 `brand.productName` 更新为 `河洛`，`brand.footerText` 更新为 `河洛 · 企业专属安全工作空间`；明确双模式字标随包资产规范（`assets/wordmark-light.svg` + `assets/wordmark-dark.svg`）与 `favicon` 接管契约 | 设计文档版本号升次版本（`V0.2.0`），仍保持「草案」或按实测进度标注 |
| W0-2 | 兼容性裁决：确认 `scripts/release-delivery.mjs` 中 `APP_IDENTITY.displayName` 由 `河洛 Forge 企业版` 改为 `河洛` 后，对 Windows NSIS 安装目录（`$PROGRAMFILES\...`）、开始菜单快捷方式及 macOS `.app` 包名升级覆盖的影响（见 §7 待确认第 1 项） | 形成明确的升级路径结论（直接切新名 vs 保持产物目录稳态仅改界面标题） |

### 4.2 Wave 1 / P0：触点去穿帮与门面升级（1–2 周，高 ROI 优先批）

本波次分为 5 个独立可并行的工作包，可在单一或分拆 PR 中落地并完成离线闭环：

#### 工作包 A：双模式主字标/锁标修复与资产清单同步
- **改动路径**：
  - `docs/assets/branding/cyber-long/primary/wordmark-light.svg`（新增，深海藏蓝字标）
  - `docs/assets/branding/cyber-long/primary/wordmark-dark.svg`（替换/规范化原 `wordmark-color.svg` 语义，保留 `wordmark-color.svg` 为向后兼容或按品牌设计对齐）
  - `docs/assets/branding/cyber-long/primary/lockup-horizontal.svg` / `.png`（拆分为 `lockup-horizontal-light.*` 与 `lockup-horizontal-dark.*`，修复白底对比度并更新副标为「智能个人助理 × 企业级智能研发」）
  - `docs/assets/branding/cyber-long/manifest.json`（更新版本号及新增/变更文件的字节数与 SHA-256）

#### 工作包 B：`@heluo/forge-brand` 令牌与前端接管升级
- **改动路径**：
  - `packages/forge-brand/src/config.mjs`：更新 `BRAND_DEFAULTS.productName` 为 `'河洛'`，`BRAND_DEFAULTS.footerText` 为 `'河洛 · 企业专属安全工作空间'`，同步默认 `logoPath`。
  - `packages/forge-brand/client.js`：
    1. 消除 `PRODUCT_TITLE` / `PRODUCT_SHORT` 与 `config.mjs` 脱节的硬编码，将标题规范化为 `'河洛'`（页签标题可根据上下文设为 `'河洛 · 智能工作台'` 或 `'河洛'`）。
    2. 新增 **Favicon 接管**：在 `applyBranding(doc, restorers)` 中将页面 `<link rel="icon">` 替换为内联 Data URI 版河洛苍螭图标（并在 `dispose` 时通过 `restorers` 还原原 `href`，保证卸载无残留），彻底解决 Web 模式（含 400 台麒麟终端浏览器标签页）仍显示上游图标的问题。
    3. 支持根据 `prefers-color-scheme` 或宿主深浅色类动态切换浅/深字标颜色（`.heluo-brand-wordmark` 使用 `var(--dsw-alias-label-primary, currentColor)`，避免在浅底/暗底失真）。
  - `packages/forge-brand/assets/`、`packages/forge-brand/locale/zh.json`、`packages/forge-brand/README.md`、`packages/forge-brand/docs/DETAIL.md`、`packages/forge-brand/docs/DETAIL.zh.md`：同步随包 SVG 与说明文案。
  - `packages/forge-brand/test/config.test.mjs`、`client.test.mjs`、`package-shape.test.mjs`：补充 Favicon 接管与还原用例，更新默认名称与 SHA-256 校验断言。

#### 工作包 C：`@heluo/forge-iam` 清除宿主穿帮与信任护栏升级
- **改动路径**：
  - `packages/forge-iam/src/routes.mjs`：
    1. 在 OAuth 回调页 `renderCallbackPage` 顶部注入内联 SVG 河洛苍螭微标（纯内联 SVG，保持 `default-src 'none'` 严格 CSP，不引入外链与脚本）。
    2. 替换 `返回 DeepSeek Harness` 与 `返回 DeepSeek Harness 继续操作` 为「返回河洛工作台」「身份已核验，可关闭此页并返回河洛继续工作」，微调浅/深色回调卡片色彩使其对齐精密藏蓝令牌。
  - `packages/forge-iam/client.js`：
    1. 改造 `CREDENTIAL_SAVE_UNKNOWN_NOTICE`、登录安全说明等用户可见文本中的 `DeepSeek Harness` 为 `河洛`（底层技术错误码与代码注释不变）。
    2. 在账号初始化向导首页与完成页增加克制温和的**透明护栏背书一行字**（如「企业统一认证保护 · 河洛不接触或保存你的密码」）与清晰的就绪引导提示。
  - `packages/forge-iam/test/` 下对应路由与 UI 文案单测：更新断言以防 `DeepSeek Harness` 回归用户可见回调页面或向导文案。

#### 工作包 D：`services/forge-desktop` 引导页升级与交互文案统一
- **改动路径**：
  - `services/forge-desktop/resources/status.html`：
    1. 嵌入内联河洛苍螭 SVG 主标（零外链、零 preload）。
    2. 取消 `color-scheme: dark` 硬编码，通过 `@media (prefers-color-scheme: light)` 完整适配瓷白藏蓝浅色模式与深渊石板暗色模式。
    3. 升级文案与感知结构：初始化态展示“**准备本地环境 → 装配企业能力 → 启动河洛工作台**”三步轻量进度指示（静态骨架感知态或按现有状态参数渲染，不增加虚假进度百分比）；失败态将“请先做什么”置于卡片视觉首位，错误码与 `logs/first-run.log` 路径以柔和的技术详情区块收拢在下方，保持排障信息完整且不失体面。
  - `services/forge-desktop/src/shell.mjs`（`TITLE`）、`services/forge-desktop/src/lifecycle.mjs`（退出确认提示）：同步更新为「河洛」。
  - `scripts/release-delivery.mjs`（`APP_IDENTITY.displayName`、`EMPLOYEE_GUIDE`、启动脚本注释，按 W0-2 兼容性裁决执行）及 `services/forge-desktop/test/*.test.mjs`、`tests/release-delivery.test.mjs`、`tests/build-employee-package.test.mjs`、`tests/build-desktop-installer.test.mjs`、`tests/build-desktop-zip.test.mjs` 对应断言。

#### 工作包 E：`README.md` 黄金 30 秒叙事重构
- **改动路径**：[根 README](../../README.md)（严格遵守根目录分工，不写入开发手册与测试命令）：
  1. **Hero 区升级**：更换为适配 GitHub/暗亮双底的 `<picture>` 标签（或居中双态兼容锁标），下方呈现主定位「**智能个人助理 × 企业级智能研发**」、Slogan「**河出龙图，智启新工 —— 一个懂你、守界、陪你长期沉淀的企业智能工作台**」，以及三枚核心特质标签（`研发日常一体` · `开放标准抗迭代` · `企业边界护隐私`）。
  2. **新增「典型工作瞬间（Day-in-the-Life）」3 格速览**：用 3 段极简的真实工作场景（① 从一条 Issue 到本地验证与审查；② 跨邮件、群聊选段与待办一线串联；③ 按需启用团队 Skill 与领域专家），让非研发与研发员工在 15 秒内产生获得感共鸣。
  3. **引入统一成熟度徽章**：用统一的 `● 本地可体验` / `◐ 联调推进中` / `○ 蓝图规划` 规范[产品方向](../../README.md#产品方向)与[产品路线图](../../README.md#产品路线图)的现状表达，在保持零虚构的前提下消除大段重复免责长句带来的阅读压迫感。
  4. **保留并精炼「价值主张」硬核矩阵**：将其定位为“为什么值得长期投入”，与[价值主张矩阵图](../assets/value-proposition-matrix.svg)形成强力收口，服务管理层与资深技术评审。

---

### 4.3 Wave 2 / P1：视觉族谱齐套与宣介体系闭环（2–4 周）

| 工作项 | 具体交付内容 | 涉及路径 |
|---|---|---|
| **1. 苍螭图标族谱齐套** | ① 在 `prompts.md` 中将 `forge-sdd` 标为已退役归档；② 新增 `forge-skills-manager`（藏卷衔珠）、`forge-devops-workbench`（玄螭中枢，替代蓝橙火箭）、`forge-engineering`（玄螭矩尺）与 `forge-hindsight`（回澜溯影）生图与矢量化规范；③ 补齐 `packages/forge-skills-manager/icon.svg`、`packages/forge-gateway/icon.svg` 等缺失图标，统一各包 `icon.svg` 的 `aria-label` 与渐变矩阵；④ 刷新 `manifest.json` | `docs/assets/branding/prompts.md`、`docs/assets/branding/cyber-long/components/`、`manifest.json`、`packages/forge-*/icon.svg` |
| **2. 升级品牌设计语言手册** | 将 `cyber-long/index.html` 从纯暗黑图库升级为支持**浅/深模式实时切换**的《河洛品牌设计语言手册》（仍保持单文件离线自包含、零外部 CDN/字体），新增：**色板与对比度卡（一键复制 Hex）**、**字体层级与间距规范**、**字标使用正反例（Do / Don't）**、**现役套件图标库（移除已退役模块，补齐新套件）** | `docs/assets/branding/cyber-long/index.html` |
| **3. 产品手册同步与三套一页纸** | ① 同步润色[产品手册](../product-manual.md)的称谓、语气与成熟度图例；② 新增三份面向不同受众的一页纸宣介/赋能资产（建议放在 `docs/assets/` 或 `docs/enablement/`，纳入仓库白名单或 `docs/` 导航）：《河洛一页价值白皮书》（管理层/评审）、《河洛 5 分钟上手卡片》（一线员工 Day-1）、《把团队经验沉淀为 Skill》（内部生态共建者） | `docs/product-manual.md`、一页纸 Markdown/自包含 HTML 资产 |
| **4. 实景双模式产品截图采编** | 在完成 Wave 1 触点升级后，基于真实或本地模拟装配的客户端（macOS / Windows / 麒麟 Web），采集浅色与暗色双模式高清界面截图（含首启页、企业登录页、技能管理器、研发工作台），经裁剪与脱敏后嵌入[根 README](../../README.md) 与[产品手册](../product-manual.md) | `docs/assets/`、README 与产品手册 |

---

### 4.4 Wave 3 / P2：800 人试点用户接受度与口碑飞轮（配合 G2–G3 试点）

配合[推广实施方案](rollout-plan.md)的 3 部门 800 人试点（Windows 约 400 人、银河麒麟 ARM 约 400 台、macOS），将推广动作从“软件安装分发”升级为“产品化运营”：

1. **按岗位打包 Day-1 黄金路径（Golden Paths，目标 TTFV ≤ 10 分钟）**：
   - **研发岗首日 3 件事**：① 1 分钟梳理陌生仓库与指定 Issue 上下文；② 一键起草合规代码与本地测试验证；③ 用预设规范完成提交前自检。
   - **日常办公/综合岗首日 3 件事**：① 30 秒聚合本周相关邮件并整理行动项；② 从选定群聊记录生成仅自己可见的纪要；③ 基于模板起草确认邮件并人工核准发送。
   - **随包预置精选 Starter Skills**：确保新用户在权限就绪后无需复杂配置即可体验到至少 2–3 个高频“开箱即用”能力。
2. **拉平银河麒麟 Web 端（50% 试点用户）产品质感**：
   - 在麒麟 `.desktop` 快捷方式、浏览器独立窗口模式（如 `--app` 无地址栏形态，需实机核验目标浏览器支持）与 `forge-brand` Favicon 接管上做到与桌面端一致的独立应用观感，避免一半试点用户产生“在用网页简陋版”的心理落差。
3. **建立“河洛共创官（Design Partners）”与双周节奏**：
   - 大批进场前 1–2 周，在 3 个试点部门各邀请 5–10 名高影响力的技术骨干或业务接口人作为种子用户，共创部门高频 Skill 并解决初期卡点；正式推广期以他们的真实提效案例背书。
   - 试点期每两周发布一期极简精致的**《河洛双周志》**（聚焦 3 条体验改进 + 2 个员工贡献的高频 Skill + 1 条真实效率案例），并开设固定时段**河洛工坊（Office Hours）**现场答疑与收集需求。
4. **补充运营级接受度指标（与 `rollout-plan.md` M1–M6 互补，不改变既定门禁）**：
   - 除既定的装机、激活、日活门禁指标外，持续追踪：**内部 NPS（净推荐值）**、**首周 3 次以上复访率**、**员工自建/共享 Skill 数量**、**阻断类体验问题 48 小时响应率**。

---

## 5. 失败模式与工程兼容风险控制

| 风险场景 | 触发条件与潜在影响 | 防护措施与回退方案 |
|---|---|---|
| **1. `APP_IDENTITY.displayName` 变更引发系统安装路径/升级断裂** | 改动底层身份或目录可能造成早期预览版与新版并存、旧快捷方式失效 | 员工显示名使用「小原」，沿用底层安装标识符。Windows/macOS 成品须验证覆盖升级、配置保留、启动与卸载。回退显示层时沿用既有安装身份与员工数据 |
| **2. `forge-brand` 随包 SVG 与 `manifest.json` 校验失败** | `packages/forge-brand/test/package-shape.test.mjs` 强制校验证明包内图标/字标与 `docs/assets/branding/cyber-long/` 源文件逐字节一致且匹配 `manifest.json` 的 SHA-256；若仅改一方未同步另一方，CI 将立即拦截 | 每次更新字标或组件图标，必须在同一变更内同步源资产、随包副本与 `manifest.json`（推荐通过统一脚本重新生成校验和），并运行 `node --test packages/forge-brand/test/*.test.mjs` |
| **3. 前端 DOM / Favicon 接管引发 React 卸载异常或误伤正文** | `packages/forge-brand/client.js` 若直接移除宿主 React 管理的 DOM 节点，会导致 `NotFoundError` 白屏；若选择器过宽，会误改聊天消息中的 `"DeepSeek Harness"` 或模型名 | 严格复用现有的 `mountReplacement`（隐藏原节点而非删除）与 `EXCLUDED_ANCESTORS` 排除链；新增 Favicon 接管必须通过 `restorers` Map 注册精确回滚函数，确保插件停用/卸载时完整恢复原 Favicon 与 `title` |
| **4. 桌面壳 `status.html` 与 `forge-iam` 回调页违反 CSP 或离线边界** | 引入外部图片 URL、外部字体 CDN、未授权脚本或 preload 桥接，将破坏现有窗口隔离模型或在内网无外网环境失效 | 两处 HTML 必须保持**零外链、纯内联 SVG + 内联 CSS**；`status.html` 保持无 preload、仅从白名单 query 参数读取纯文本；`forge-iam` 回调页保持 `default-src 'none'` 与既有 `nonce` 策略 |
| **5. 混淆“离线通过”与“真实双端/企业就绪”** | 离线单元测试与静态检查全绿后，误以为 Windows/麒麟真机渲染、品牌消费面或试点口碑已自动达成 | 严格按 §6 分层验收：Wave 1/2 的离线单测仅证明代码与资产契约正确；双端浅/深色渲染、麒麟浏览器 `--app` 模式与企业 IAM 真实回调均标为「待真机/企业实测」，在目标机取证前不宣称完成 |

---

## 6. 分层验收标准与验证命令

### 6.1 分波次可判定验收断言

- **「小原」员工入口验收**。Web 离线测试断言 `productName`、`footerText`、侧栏显示名、页面标题、Web 清单与安装名。向导显示标准欢迎语，首日任务使用合成示例。员工包和安装器测试校验显示名与升级身份。目标宿主浅/深主题、Windows/macOS 成品升级、企业 IAM 和消息入口按[启动 UX 实施方案 §1.1](2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原员工入口统一实施方案)实测。

以下 W0/W1 断言记录 2026-12-01 的原验收基线。

- **Wave 0 验收**：
  1. [品牌与外观详细设计](../design/plugins/forge-brand.md) 明确双模式字标路径、默认名称「河洛」及页脚「河洛 · 企业专属安全工作空间」，且 `pnpm check:docs` 零错误。
  2. `APP_IDENTITY.displayName` 变更对安装目录/升级的影响有明确书面裁决记录。
- **Wave 1（P0）验收**：
  1. 全仓检索 `packages/forge-iam/src/routes.mjs`、`packages/forge-iam/client.js`、`packages/forge-brand/`、`services/forge-desktop/resources/status.html`，面向终端用户的 UI 字符串中**零出现** `DeepSeek Harness` 与「河洛 Forge 企业版」（底层架构注释、旧测试兼容夹具与契约字段除外）。
  2. `packages/forge-brand` 单测验证：默认 `productName === '河洛'`、交互主色 `#2563EB` 在浅底 `#FFFFFF` 与暗底 `#090E1A` 均满足 $\ge 3:1$ 对比度、Favicon 接管与 `dispose` 还原成立、随包 SVG 与 `manifest.json` SHA-256 逐字节一致。
  3. `status.html` 与 `routes.mjs` 渲染测试通过：浅色与暗色 CSS 变量完整存在、无外链请求、内联苍螭 SVG 存在且不破坏已有错误码与排障字段展示。
  4. [根 README](../../README.md) 通过 `pnpm check:docs` 链接与锚点检查，保持产品宣传向定位（无内部调试命令）。
- **Wave 2（P1）验收**：
  1. `packages/` 下所有现役用户可见扩展包均拥有同源苍螭家族 `icon.svg`，且全量通过 `manifest.json` 与 `package-shape` 校验；`forge-sdd` 仅保留归档说明。
  2. `docs/assets/branding/cyber-long/index.html` 支持离线打开与浅/深模式切换，无外部资源引用。
  3. `README.md` 与 `docs/product-manual.md` 均已合入经过脱敏核验的双模式实景截图（待真机环境就绪后完成）。
- **Wave 3（P2）验收（真实试点期）**：
  1. 研发与办公两套 Day-1 黄金路径经 10 名内测/种子用户在 Windows 与银河麒麟环境实操走通（首次完成核心任务耗时 $\le 10$ 分钟）。
  2. 麒麟终端独立窗口图标、标签页 Favicon 与桌面启动器观感经人工抽检一致。
  3. 《河洛双周志》与试点 NPS / 复访率数据按周/双周纳入试点复盘报告。

### 6.2 标准离线验证命令（每波次提交前必跑）

```sh
# 1. 文档元数据、编号唯一性与全库链接检查
pnpm check:docs

# 2. 仓库结构、包清单与版本一致性检查
pnpm check:repo
pnpm check:version

# 3. 品牌、IAM 与桌面壳定向单元测试
node --test packages/forge-brand/test/*.test.mjs
node --test packages/forge-iam/test/*.test.mjs
node --test services/forge-desktop/test/*.test.mjs

# 4. 全量离线单测与变更格式检查
pnpm test:unit
git diff --check
```

---

## 7. 待确认事项

| # | 问题 | 需要谁回答 | 截止门禁 |
|---|---|---|---|
| 1 | `scripts/release-delivery.mjs` 中的 `APP_IDENTITY.displayName` 改为「河洛」时，Windows NSIS 安装目录名与 macOS `.app` 包名是同步切换为「河洛」，还是为兼容早期预览版保留底层安装目录名不变、仅更新应用内与说明文案？ | 项目负责人 / 平台组 | **W0 已裁决（PR #576）**：保留底层 `appId` / `upgradeGuid` / `productName` / `executableName` 不变，仅将面向用户展示的 `displayName` 切换为「河洛」 |
| 2 | `@heluo/forge-brand` 中的 `brand.supportLink` 在内部试点时指向哪一处内部门户或帮助中心占位域名（如 `https://help.corp.example/heluo`）？ | 平台组 / IT 支持 | **W1 结束前** |
| 3 | 银河麒麟（aarch64）试点终端预装浏览器是否稳定支持独立应用窗口参数（`--app=`）及桌面 `.desktop` 图标刷新，以保证 Web 端观感与桌面客户端拉平？ | 平台组（麒麟实机探针） | **W2 / G2 试点准入前** |
| 4 | 一期 3 个试点部门的「河洛共创官（种子用户）」名单及《河洛双周志》企业内部发布渠道（如企业 IM 公告群或内部社区）由谁对接？ | 项目负责人 / PMO | **W3 / 试点进场前 2 周** |

---

## 8. 交付与状态跟踪约定

- 本方案按推荐路线作为品牌升级的唯一实施总纲；各 Wave 实施时，对应 PR 须在说明中引用 `CORP-DSH-PLAN-032` 与具体工作包编号（如 `W1-B`、`W1-C`）。
- 每一波次完成后，在对应变更中更新本方案的「文档状态」「最后更新」与「门禁」实测证据引用，并同步维护[品牌与外观详细设计](../design/plugins/forge-brand.md)的「实现与验证记录」；不虚报未在真机与企业环境实测的交付结论。
- 「小原」员工入口、首次体验与安装兼容的交付进度由启动 UX 实施方案 §1.1 维护。

### 8.1 跟踪 Issue 映射

| 跟踪项 | 范围 | GitHub Issue | 关联 PR 与当前状态（核对日期：2026-12-01） |
|---|---|---|---|
| **总跟踪（Epic）** | 全方案 W0–W3 总控与门禁收口 | [issue #570](https://github.com/hrygo/heluo-forge/issues/570) | 实施总方案已通过 PR #575 合入 `main` |
| **W0 / W1（A–D）** | 设计契约对齐、统一称谓「河洛」、清除 IAM 宿主穿帮、桌面壳引导页与 Favicon 接管 | [issue #571](https://github.com/hrygo/heluo-forge/issues/571) | PR #576 已合并（本地与 CI 校验通过；PR #578 补充应用内正式插槽接管，待合并） |
| **W1（E）/ W2（2–4）** | 重构 README 与产品手册叙事、双模式设计语言手册、一页纸赋能资产与实景截图 | [issue #572](https://github.com/hrygo/heluo-forge/issues/572) | PR #577（离线叙事、手册与赋能资产已就绪，18/18 CI 绿灯待合并）；W2-4 真机截图待实机补齐 |
| **W2（1）** | 补齐河洛苍螭子组件图标族谱并归档已退役 `forge-sdd`，并完成客户端运行时与员工交付包端到端闭环 | [issue #573](https://github.com/hrygo/heluo-forge/issues/573) | PR #580（4 套新组件 48 个资产、5 包逐字节绑定、运行时 SVG 与交付包闭环守卫，待合并） |
| **W3** | 800 人试点 Day-1 黄金路径、银河麒麟 Web 质感拉平与内部口碑运营机制 | [issue #574](https://github.com/hrygo/heluo-forge/issues/574) | PR #579（试点实施资产已就绪，待合并）；10 人 TTFV 实测与麒麟真机核验待落地 |
