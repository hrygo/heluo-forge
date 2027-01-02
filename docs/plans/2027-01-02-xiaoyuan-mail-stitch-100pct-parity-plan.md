# 小原邮件程序与 Stitch 设计稿 100% 一致性实施与四级门禁验收方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-PLAN-055 |
| 文档名称 | 小原邮件程序与 Stitch 设计稿 100% 一致性实施与四级门禁验收方案 |
| 版本 | V1.0.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | 小原 Work 平台组 / 邮件插件实施组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | 覆盖目标 Stitch 项目 `2902248921727723040`（`DESIGN.md` 与 `F1`–`F30`）与 `@heluo/forge-plugin-mail`、`@heluo/forge-ui` 及跨包悬浮横幅共存的五维一致性契约、四阶段实施流水线与 Gate 1–4 准出门禁；仅在全部四道门禁通过后方可在[验证记录](../design/verification/forge-plugin-mail.md)签署程序与设计稿 100% 一致 |

> **编制依据**：基于 `origin/alpha`（`.dsh-version = 0.4.0-rc.2`）实测复盘、目标 Stitch 画布 [`2902248921727723040`](https://stitch.google.com/projects/2902248921727723040) 全量设计真源，以及[全栈体验优化设计与差距分析](../design/xiaoyuan-mail-dsh-ux-optimization.md)（`CORP-DSH-DESIGN-046`）、[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、[插件统一 UI 框架规范](../design/plugin-ui-framework.md)（`CORP-DSH-DESIGN-043`）、[产品 UI 设计规范](../design/ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）与[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（`CORP-DSH-ARCH-011`）。
>
> **关联文档**：[全栈体验优化设计与差距分析](../design/xiaoyuan-mail-dsh-ux-optimization.md)（`CORP-DSH-DESIGN-046`）、[小原邮件原生集成主设计](../design/xiaoyuan-mail-native-integration.md)（`CORP-DSH-DESIGN-040`）、[小原邮件实现与验证记录](../design/verification/forge-plugin-mail.md)、[UI/UX 摸底与优化方案](2026-12-28-xiaoyuan-mail-ux-ui-audit-and-optimization-plan.md)（`CORP-DSH-PLAN-053`）、[统一 UI 框架实施方案](2026-12-29-plugin-ui-framework-implementation-plan.md)（`CORP-DSH-PLAN-054`）。

---

## 1. 背景与 5 项结构性逃逸盲区复盘

此前离线单测全绿时，活宿主与 macOS 已打包桌面端实测仍持续暴露出真实 UI 与运行时偏差（如页内伴读流缺 `facets: { conversation: true }`、多插件顶部横幅互相压盖并遮挡邮件顶栏、窄三栏下长中文附件名被挤成单字、宽表 `officeKit` PDF 预览默认缩放裁切右缘）。复盘根因集中在 5 项结构性盲区：

1. **无排版引擎单测盲区**：`react-test-renderer` 与正则 CSS 断言运行在 Node `vm` 里，不计算真实 Flexbox 收缩、`@container` 查询与 `clamp()` 结果，无法发现窄栏挤压与换行失败。
2. **单插件隔离与多插件宿主叠装脱节**：单独测试 `@heluo/forge-plugin-mail` 无法暴露 `@heluo/forge-core-iam`（`.fiam-banner`）与 `@heluo/forge-engineering-bundle`（`.heluo-engineering-teamflow-banner`）同时挂载于 `shell.overlay` 时的层叠碰撞。
3. **理想短夹具与真实企业极值语料脱节**：设计稿常使用 10 字短标题与 2 位收件人，而真实企业场景包含 40+ 字长中文文件名、20 位收件人、宽列电子表格、会话过期 `localReadOnly` 只读态与缺失字体环境。
4. **静态画面与宿主动态契约脱节**：静态 HTML 无法覆盖 DSH `0.4.0-rc.2` 实时会话投影门控、`4.5s` 撤销状态机、`AbortController` 取消中止及 `dsh-resource://mail/*` 跨账号隔离。
5. **双向漂移缺乏唯一裁决优先级**：当 Stitch HTML 画出宿主公开 API 不提供的能力或不存在的 CSS 变量时，若未同步反向回写画布，会反复产生“代码一套、画布一套”的漂移。

---

## 2. 五维一致标准与冲突裁决铁律

### 2.1 「100% 一致」五维刚性判据

| 维度 | 刚性验收判据 |
| --- | --- |
| **L1 令牌与视觉层** | 100% 复用 `@heluo/forge-ui` 的 `61` 项 `LIVE_DSW_TOKENS` 与 `--fui-*`/`--fmail-*` 语义层；亮/暗双主题边框极性 `l1 → l4` 与实机 DSH `0.4.0-rc.2` 一致；最小字号 `>= 11px`、字重 `<= 500`；1x / 2x DPI 边框对称；全量 CSS 遵守 `zIndexCeiling: 1200`。 |
| **L2 几何与响应式层** | 在 **4 档基准视口**（`1440×900` 标准双/三栏、`1280×800` 阅读区占比 `>= 68%` 且 `< 1440px` 右栏互斥、`900×800` 窄屏单栏钻取、`1280×500` 矮屏 `QuickOverlay` 密度折叠）下：**`0` 非法包围盒重叠、`0` 水平溢出（`scrollWidth <= clientWidth`）、`0` 单字截断（可见文件名/标题宽度 `>= 48px` 且芯片内文件名 `>= 140px` 或整行可读）**。 |
| **L3 文案与品牌层** | 图标、按钮文案、悬停 `title` 与 `aria-label` 与 Stitch 逐字一致（全站 DSH 交互统一为 AI 星芒 + `小原`，默认工作区统一称「小原邮件工作区」）；品牌称谓严守 `小原 Work / XiaoYuan Work` 半角空格规范与中文引号 `「…」`；员工界面 **`0` 禁用工程术语**（`P0/P1/P2`、`FTS5`、`SID`、`triage_version`、`LIKE 回退`、`MAIL_NOT_BOUND`、`宿主未开机`、`退栈`、`孤立备份目录`、`增量游标`）。 |
| **L4 状态与旅程层** | 每个功能面覆盖 **5 态完备**（空态 / 骨架加载 / 极值正常态 / 会话过期 `localReadOnly` / 异常与 DLP 阻断）；快捷键、`Esc` 退栈、焦点陷阱、跨会话定位无断点。 |
| **L5 多插件宿主合成层** | 在真实 DSH `0.4.0-rc.2` 全套随包扩展共存下，与宿主侧栏、标题栏窗控热区、`@` 引用、`/mail` 选择器、待办行动卡、`dsh-resource://mail/*` 及跨包悬浮横幅（IAM / Teamflow）互不遮挡、互不串态。 |

### 2.2 冲突唯一裁决铁律

> **`DSH 0.4.0-rc.2 宿主安全与公开 API 硬边界` > `DESIGN.md + @heluo/forge-ui 设计系统规范` > `Stitch F1–F30 单屏 HTML`**

- **代码落后于设计稿且宿主支持**：无条件修改源码对齐 Stitch；
- **Stitch 超出宿主公开 API 或违背安全边界**（例如 `blob:` PDF 内置工具栏展示临时 UUID、无回调百分比进度条、非实机令牌名）：在同一变更中反向更新 Stitch 对应文件，并在 `CORP-DSH-DESIGN-046` 与本方案 §4.2 登记物理边界白名单，严禁留存未闭环漂移。

---

## 3. 四阶段实施流水线

### 3.1 Phase 0：极端企业合成夹具（Chaos Fixture）规格

活宿主与浏览器视觉巡检统一使用脱敏极端夹具（全部域名采用 `corp.example` / `partner.example` / `vendor.example`，工号采用 `E1001`）：

- **极端主邮件**：48 字中文长主题、20 位收件人/抄送人、3 层历史折叠线程；同封挂载 5 类附件（42 字长中文宽表 `.xlsx` `已就绪`、`建设周报_失败样本.docx` `下载失败`、`季度方案_下载中.pdf` `下载中 45%`、`历史归档_云删样本.pptx` `云端已删除`、`自动化脚本.command` 高危扩展名需二次确认）。
- **安全与降级集**：`clean` 紧急/重要/普通邮件、`spam` 垃圾邮件（带附件以测垃圾锁）、含 `PROBE_DLP_HARD_MARKER` 的敏感邮件、含 `PROBE_DLP_CONFIRM_MARKER` 的待确认邮件，以及可切换的 `localReadOnly` 与跨包 `.fiam-banner` / `.heluo-engineering-teamflow-banner` 悬浮横幅状态。
- **全工作台数据**：今日聚焦（含 `0` 值项验证不渲染 `0` 值废卡）、每日晨报 + `ctx.schedule` 任务、待办与外部承诺、知识草稿、优先级规则（含手工覆盖邮件验证「保留用户手动判级」护栏）、自定义模板与 4 态发信任务（`queued`、`sent_confirmed`、`sent_unknown`、`rejected_known`）。

### 3.2 Phase 1：真实 Chromium DOM 几何与计算样式扫描探针

在隔离活宿主（`/usr/local/bin/dsh --profile web --port 4498` + 独立模拟 OpenAI 网关 `127.0.0.1:4499/v1`，与用户运行态完全隔离）上通过真实 Chromium（Playwright）自动执行：

1. 渲染全部 Stitch `F1`–`F30` 本地 HTML 屏获取基准快照；
2. 驱动活宿主遍历 `M1`–`M6` 全状态 × 亮/暗双主题 × 4 视口（`1440×900`、`1280×800`、`900×800`、`1280×500`）；
3. 逐态跑浏览器内 DOM 几何硬断言（`horizontalOverflow`、`boundingBoxOverlap`、`singleCharTruncation`、`contractRatios`、`runtimeClean`）；
4. 合成「左：Stitch 设计稿 / 右：真实活宿主渲染」并排拼图（Contact Sheet）供逐帧目视复核。

### 3.3 Phase 2：`M1`–`M6` 模块分组双向清零矩阵

| 批次 | 映射 Stitch 屏号 | 源码范围 | 核心对齐与极端验收焦点 |
| --- | --- | --- | --- |
| **M1 壳层、导航与多插件共存** | `F1`、`F4`、`F7`、`F16` | `layout.css`、`tokens.css`、`GlobalToast`、跨包横幅避让 | 40px 子导航、亮暗双主题、1x/2x 边框、`900px` 单栏钻取、IAM + Teamflow 双横幅共存零遮挡、单槽 Toast `+N` 仲裁 |
| **M2 阅读器、附件与高保真预览** | `F1`、`F15`、`F25` | `MailList`、`Reader`、`AttachmentLightbox`、`list-reader.css` | `1280×800` 阅读区占比 `>= 68%`、长主题与 20 收件人折叠、邮件头下方默认折叠附件条、窄三栏芯片换行不挤成单字、极速预览 vs `officeKit` `FitH` 高保真 PDF + 缺字条 |
| **M3 富文本写信与四态发信安全** | `F2`、`F8`、`F14` | `Compose`、`ComposeRichEditor`、`ComposeTemplateGallery`、`MailSendLifecycleCard`、`RecallModal` | 非阻塞写信抽屉、模板画廊、`/` 常用语、`25 MiB` 附件上限与超大附件引导、`SendGate` C3 确认、`4.5s` 倒计时撤销、`sent_unknown` 对账、发后撤回 |
| **M4 对话轻量层与宿主原生槽位** | `F5`、`F6`、`F17`–`F24`、`F26`、`F27` | `ComposerCapsule`、`QuickOverlay`、`MailChatCards`、`MailActionCardBody`、`MailRightPane`、`native-*`、`mail-resources.ts` | 胶囊 4 态、速览浮层 3 档高度密度、`@` 芯片、`/mail` 选择器、右键菜单、2 枚工具卡、`turnTail` 引导卡、待办行动卡、`dsh-resource://mail/*` |
| **M5 默认工作区与页内嵌入式伴读** | `F28`–`F30` | `MailEmbeddedChatPane`、`client.ts` 工作区桥、`mail-workspace.mjs` | 「小原邮件工作区」自动归属、`420px` 页内实时对话流与卡片投影、`< 1440px` 与抽屉互斥、`<= 920px` 抽屉化、`全屏打开` 无缝续聊 |
| **M6 高阶工作台、检索与设置引导** | `F3`、`F9`–`F13` | `TodayWorkbench`、`BriefingDrawer`、`BriefingScheduleCard`、`TodosPanel`、`KnowledgeWorkbench`、`PriorityRulesPanel`、`GlobalSearchModal`、`ConnectCard`、`Settings` | 今日聚焦零 `0` 值废卡、晨报与定时调度降级态、规则重算「保留用户手动判级」护栏、全局检索高亮、连接引导 5 态、分组设置页与 `< 2 GB` `diskLow` 告警 |

### 3.4 Phase 3：棘轮固化防回退

将每轮检出并修复的静态令牌/禁词/文案规则与 CSS 结构断言永久沉淀至 `packages/forge-plugin-mail/test/unit/stitch-100pct-parity.test.mjs` 与 `scripts/lib/ui-registry.mjs`，纳入全仓 `pnpm check` 必跑门禁。

---

## 4. 四级递进验收门禁

### 4.1 Gate 1 – Gate 4 准出标准

| 门禁 | 验收范围 | 通过硬指标 |
| --- | --- | --- |
| **Gate 1 静态契约与双端语料** | 仓库源码 + Stitch 项目 `2902248921727723040` 全量文件 | `pnpm check` 全绿；`@heluo/forge-ui/testing` 8 项守卫与 `ui-registry.mjs` 通过；源码与 Stitch 双端 **`0` 禁词、`0` 废弃品牌/限额残留、`0` 不存在令牌** |
| **Gate 2 隔离活宿主几何与并排对照** | 真实 DSH `0.4.0-rc.2 --profile web` + Chaos Fixture × 双主题 × 4 视口 | **`0` 非法重叠、`0` 水平溢出、`0` 单字截断、`0` 比例违约、`0` 控制台/页面错误**；`M1`–`M6` 并排拼图逐帧目视复核无视觉差异 |
| **Gate 3 macOS 已打包 `.app` 真机合成验收** | 最新 alpha macOS `.app` + `mock-IAM`（后台无干扰取证） | Electron 标题栏/红绿灯热区、多插件横幅共存、`auth-frame` 登录与 `90s` 续期、`officeKit` 真 PDF 预览、Finder 文件动作与会话过期只读降级全通 |
| **Gate 4 人工像素级终审签收** | `F1`–`F30` 并排拼图报告 + 物理边界白名单 | 项目负责人确认除白名单外视觉、布局、文案与交互差异均为 `0` |

### 4.2 宿主物理边界白名单（受裁决铁律约束）

| 编号 | 边界现象 | 原因与裁决结论 |
| --- | --- | --- |
| `HB-01` | `officeKit` 高保真预览 `blob:` PDF 工具栏展示内部随机 UUID | 为保留响应 `content-type: application/pdf` 校验、`x-fmail-missing-fonts` 解析与超时自动回退极速模式，客户端采用 `fetch` + `blob:` URL 并附 `#navpanes=0&view=FitH`；不改为绕过校验的同源直连 `iframe` |
| `HB-02` | `officeKit` 转换阶段不展示真实百分比进度条 | DSH `0.4.0-rc.2` `ctx.officeKit.convert()` 无进度回调，仅展示诚实不确定加载态与可取消按钮 |
| `HB-03` | `ShortcutRegistry` 在 `web:linux` 省略自定义全局快捷键 | DSH `0.4.0-rc.2` `web:linux` 平台仅开放固定 3 键白名单，`native-shortcuts.ts` 主动省略以防注册失败 |

---

## 5. 执行台账与本轮验证状态

| 阶段 / 门禁 | 基线与执行日期 | 实测结果 | 备注 |
| --- | --- | --- | --- |
| **方案落盘（`CORP-DSH-PLAN-055`）** | `2027-01-02` / `feat/1311-mail-stitch-100pct-parity` | 已通过 | `check:docs`（`367 files / 182 controlled docs`）、`check:repo`、`check-docs-lane-guard.mjs` 全绿 |
| **Gate 1 双端静态扫描与 Stitch 回写** | `2027-01-02` | 已通过（`0` 违规） | 覆盖仓库 UI `68` 文件 + Stitch `2902248921727723040` 全量 `39` 文件；已回写 Stitch `25` 份文件（`26 MB → 25 MB`、`F24`/`F25` 已实现状态、21 屏 `0.3.0-rc.2 → 0.4.0-rc.2` 徽章、`F21`/`F23` 清除「退栈」工程黑话），双端复扫 `0` 禁词、`0` 废弃品牌/限额残留、`0` 不存在令牌 |
| **Gate 2 活宿主全量几何与并排复核** | `2027-01-02` | 已通过（`23/23` 状态 `0` 违规） | 基于隔离 DSH `0.4.0-rc.2 --profile web` + Chaos Fixture（48 字主题、20 收件人、4 态附件、宽表 `.xlsx` + 真实 `dsh-office-kit` PDF、IAM + Teamflow 双横幅共存、亮暗双主题、4 视口）实测捕获并修复 4 项真实 UI 缺陷：① `MailEmbeddedChatPane` 早返回后调用 `useEffect` 致 React #310 崩溃；② `QuickOverlay` 居中输入框按 `anchorPos.maxHeight` 降档 `effectiveTier` 防止邮件列表被压为 `0px`；③ `openDraftFor`/`openDraftById` 与 `< 1440px` 顶栏 `小原` 双向互斥及 `workbench.css` `<= 1320px` `[data-embedded-chat-open="true"]` 单栏折行防止待办/今日/知识挤成单字；④ `MailEmbeddedChatPane` 3 列紧凑起始卡与 24 字长标题截断。复扫 `M1`–`M6` 共 `23` 态：**`0` 重叠、`0` 溢出、`0` 单字截断、`0` 比例违约、`0` 控制台/页面错误** |
| **Gate 3 macOS 已打包 `.app` `mock-IAM` 真机复验** | 待切包（`v0.4.0-alpha-4`） | 待测 | 需合入本分支并重打包 macOS `.app` 后使用 `mock-IAM` 复验 |
| **Gate 4 人工像素级终审签收** | 待终审 | 待定 | 已输出 `M1`–`M6` 并排拼图报告供项目负责人逐屏签收 |
