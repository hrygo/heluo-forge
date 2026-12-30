# 小原邮件（Zy-Mail）DSH 原生集成与重构规划方案

## 文档信息

| 项 | 内容 |
| --- | --- |
| 文档编号 | CORP-DSH-DESIGN-040 |
| 文档名称 | 小原邮件（Zy-Mail）DSH 原生集成与重构规划方案 |
| 版本 | V3.6.3 |
| 文档状态 | 评审稿 |
| 密级 | — |
| 编制 | Agent（代拟） |
| 负责 | DSH 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-30 |
| 目标运行时 | 小原 Work（DSH 版本锚定仓库根目录 `.dsh-version`） |
| 门禁 | 仓库已建立 `@heluo/forge-plugin-mail` 并完成 Stage 1 收发闭环、Stage 1.5 三区快捷浮窗（实时指标/5 项快捷提问/5 视图原生 Dock/紧凑分栏）与安装期冲突治理、零前置对话登录引导卡（`mail-auth-required` + `conversation.chat.turnTail` + 7 个 `tool.call.toolview`）、7 个只读原生工具（常驻上下文 812 / 1000 tokens，零参数唯一性告警）与冷热分层 `xiaoyuan-mail` Skill、SQLite v9（29 张 `STRICT` 表 + 23 索引 + 可选 FTS5 trigram）、安全 HTML 富文本撰写与草稿附件暂存工作台（`ComposeRichEditor` + `parse5` 出站净化、`mail_draft_attachment` 原子暂存与 `draftDigest` SHA-256 绑定、DLP 附件名/文本扫描、可视模板画廊、常用语、斜杠命令、本地草稿切换与专注模式）、浮层锚定与筛选面板精修（修复 `container-type: inline-size` 误作固定定位包含块偏移）、本机受控附件缓存与主进程流式落盘下载（`mail_attachment_cache` + `<profileDir>/mail-attachments/acc_<accountHash>/`、`<= 50 MB` 默认低优静默缓存与点击提权、`2 GB` 单文件与单账号 LRU 配额保护活跃读租约及活跃草稿引用、`stream-download` 与 `kind: 'trs-preflight'` 预检、退役 `kind: 'binary'` 全量 `base64` 缓冲、`open` 高危扩展名二次确认 / `reveal` / `save-as` 原生文件动作）、零外部依赖本机只读办公文档预览与多附件打包导出（DOCX/XLSX/PPTX `<= 25 MB`、CSV/TSV `<= 5 MB`、`parse5` 净化 Markdown `<= 2 MB` 与 `img-src 'none'` 沙箱、最多 50 个 / `100 MB` 去重 UTF-8 ZIP 打包）、桌面端受控 `kind: 'upload'`（`<= 26 MB` `multipart/form-data`）附件上传代理、`clean` 安全富媒体双模式沙箱与防 SSRF/DNS rebinding 外部图片代理、人工二步确认发后撤回（`mbox:recallMessage2`，单次不重试与 `recall_unverified` 保守态）、自定义模板 CRUD 与占位符实时预览、NFKC 与内联语法结构化检索、模块化 `src/routes/*.mjs` 路由分发、DSH 全量 CSS/无障碍/架构守卫与 `UnifiedBannerSlot` 收敛、今日驾驶舱（待人工确认发送卡、排期容量 `N/5`、重点延后预设、派单新建/自动核对回执/免回）、已发送文件夹筛选项适配、确定性优先级规则/分诊与 5 秒撤销/严格 `thread_id` 富时间线/已回复信号、持久化多批晨报与读信研判卡、多口径截止日冲突识别、云端已删邮件/附件识别与本地摘要降级及同步后后台渐进正文缓存（`#1438`）、Coremail 会话过期/离线时的本地只读工作台降级模式（`#1442`/`#1444`），以及 `040E` 安全实体货架与可选 `devopsWorkbench`/`giteeAdapter` 只读联动的离线单测（含 `#1430` 晨报抽屉分组/跨信关联修复与 `M4`/`M5`/`M7`/`M10` 离线回归）、静态门禁与本地 mock-host Playwright 双主题预览（`1280×800` / `1440×900` / `480px`）验证。真实企业 IAM + Coremail M2 实机联调、桌面端流式下载/原生文件动作与上传代理重建 `.app` 与企业实机验收、M0-B 宿主定时调度/后台推送/LLM 探针，以及真实桌面宿主亮暗双模式与对话卡片目视验收仍待完成。 |
| 模块状态 | 离线实现、单测与本地模拟双主题预览通过（企业实机与桌面宿主目视验收待验） |

> **编制依据**：[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[SQLite 存储扩展与使用规范](../engineering/sqlite-storage-conventions.md)（`CORP-DSH-ENG-004`）、[小原 Work 产品 UI 设计规范](ui-design-guidelines.md)（`CORP-DSH-DESIGN-036`）、`@heluo/forge-core-policy` 当前内容规则引擎（作为策略服务实现依据；邮件插件只经公开 `ctx.policy` 服务消费）、`@heluo/forge-plugin-skills-manager` 前端构建范式，以及上游 Zy-Mail `v2.0.11` 能力与架构盘点。
>
> **方案定位**：本文定义小原邮件（Zy-Mail）演进为 DSH 原生插件（`@heluo/forge-plugin-mail`）的完整重构规划，并配合[`dsh-mail` 插件整合吸收与全局统筹规划方案](../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）确立 HeLuoForge 为唯一真源。全套 `1 + 11` 文档采用「**M0 壳内登录桥 + 四阶段演进（含 Stage 1.5 对话轻交互与冲突治理增量）+ 双级成熟度**」统一治理：Stage 1（V1.0）为已收敛至实施合同级的最小安全收发闭环（含[模块 11](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md) 桌面壳融合登录与会话保活设计）；Stage 1.5 在单一权威底座上增补对话轻交互面（主面板 + 对话胶囊/浮窗）与安装期旧插件默认停用治理；Stage 2–4 子文档已对齐 `origin/main` 离线实装升为评审稿（其余增量能力与实机验收仍受各自前置门禁约束），并共享一套跨阶段增量演进的 SQLite 数据架构（[模块 9](xiaoyuan-mail-native-integration/09-sqlite-data-model.md)）。
>
> **关联文档**：[全栈体验优化设计与差距分析](xiaoyuan-mail-dsh-ux-optimization.md)（`CORP-DSH-DESIGN-046`）。

## 1. 建设背景、目标与架构原则

### 1.1 要解决的三个核心问题

1. **宿主融合割裂**：独立邮件 WebUI 与桌面助手分属两套界面，无法复用 DSH 的主题、样式与导航体系。原生插件零修改挂载 DSH 公开槽位，在运行态完全融入小原 Work 桌面壳。
2. **高密度阅读体验不足**：在 `1280×800` 视口且宿主侧栏展开（`224px`）的原生壳内，界面兼顾窄列表浏览与宽阅读区读信。Stage 1 设定明确可测目标：同屏至少完整呈现 5 行邮件摘要，阅读区净宽占比 `≥ 68%`（唯一像素真值见[模块 2 §1.2](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md#12-1280800-1440900-空间预算唯一真值)）。
3. **发信安全边界分散**：Host 唯一负责草稿摘要计算、共享引擎 DLP 检查、受保护收件人核验、发送确认、投递作业调度与零正文审计。任一安全环节不可用时执行失败关闭（fail-closed），对结果未知的投递绝不伪装成功、绝不自动重投。

### 1.2 全局硬约束

- **零修改 DSH 宿主源码**：插件仅使用锚定 `.dsh-version` 的真实公开槽位（`sidebar.panellist`、keyed `main`、`settings.section` 及可选辅助槽位），不改写宿主 DOM 或 URL。
- **前端工程形态（原生运行态 + 多文件开发态 + 单文件打包态）**：运行态为原生 DSH 插件（零主面板 iframe，仅不可信邮件正文使用 `srcdoc` 沙箱）；开发态使用多文件 React + TSX + CSS 模块化开发；构建态通过 `esbuild`（复用 `client-jsx-runtime.ts` 与 `loader: { '.css': 'text' }`）确定性打包为单文件 `lib/client.js`，并配套 SHA-256 产物校验、`tsc --noEmit`、静态隔离守卫与开发态独立预览台。
- **样式与容器隔离**：全部 CSS 选择器以 `.fmail-root` 为根，类名使用 `.fmail-*`，容器查询命名为 `fmail-root`、`fmail-mailbox-list`、`fmail-detail`，自适应宽度采用 `cqi`（不用 `vw`），颜色全量映射宿主 `--dsw-*` 语义 Token，图标采用 `16×16` 线性 SVG（`currentColor`），禁用功能性 Emoji。
- **Host 唯一权威与失败关闭**：草稿修订、`draftDigest`、受保护收件人策略、`spam_state`、DLP、发送确认、发送作业、对账证据与零正文审计全部由 Host 唯一产生；Client 只渲染快照并提交期望版本。共享内容规则加载失败（含 `ctx.policy.scanContent` 返回 `invalid`/`unavailable`）、扫描不完整、策略损坏或 IAM 失效时一律拒绝发送。
- **统一数据模型基线**：全套 4 个阶段共享同一套 SQLite 命名与约束基线（`account_id`、`mail_message`、`mail_draft`、`mail_send_confirmation`、`mail_send_job`、`mail_audit_event`、`spam_state`、全表 `STRICT` + `json_valid` + ISO-8601 UTC `TEXT` 时间戳），Stage 2–4 在 Stage 1 基表上纯增量演进，不另起平行表结构。

### 1.3 架构取舍

| 备选方案 | 评估结论 | 决策 |
| --- | --- | --- |
| 继续演进 `032G` iframe 桥接 | 状态权威与发送审批分裂在两端，无法收敛 Host 唯一权威 | 否决作为终态 |
| 内嵌现有 WebUI 并渐进替换 | 长期并存两套身份与权限桥，维护成本高 | 否决作为终态 |
| 一次性重写并交付上游全量功能 | 会将 Today/知识/规则/CLI/工具高耦合域与核心收发捆绑，拉长安全上线周期 | 否决一次性交付 |
| **按四阶段分步重构，Stage 1 首发最小安全收发闭环（含智能收件人排序与 4.5s 延迟撤销）** | 直接解决宿主融合、高密度阅读与发信安全，允许在 M0 就绪前离线验证安全核心，同时为 Stage 2–4 预留统一演进锚点 | **采用** |
| 前端单文件手写大脚本 vs. 多文件 TSX + `esbuild` 打包 | 邮件应用页面复杂，单文件手写难以维护；借鉴 `forge-plugin-skills-manager` 打包为单文件 `lib/client.js` 兼顾工程可维护性与原生运行态 | **采用 TSX + `esbuild` 打包** |

### 1.4 既有资产继承与 DSH 原生融合矩阵

| 模块 | 继承 Zy-Mail 既有高价值资产 | 明确剥离的历史包袱 | DSH（小原 Work）原生融合创新 |
| --- | --- | --- | --- |
| **模块 1 壳层与导航** | 快捷键速查、IME 合成态防误触、非侵入同步反馈 | 独立桌面壳状态条、独立更新弹窗、自绘主题与独立侧边栏 | 零修改挂载 DSH 公开槽位、TSX + `esbuild` 单文件打包、全量 `--dsw-*` Token 与 `cqi` 容器查询 |
| **模块 2 列表与阅读** | 线索聚合、通讯录反查显示名、分页-水位解耦 | 本地 Bayes 启发式垃圾分类、旧双态迁移投影 | `1280×800` 原生壳阅读区净宽 `≥ 68%`、`srcdoc` + Host 白名单 CSP 沙箱，预留 Stage 2 读信研判卡位 |
| **模块 3 写信与发送安全** | 14 级收件人排序与 `RecipientPicker`（含最小化 OAB 与显式绑定）、发前预警、受保护收件人、4.5s 延迟撤销 | 独立写信弹窗、手写局部正则敏感词表、非原子草稿覆盖 | 经 `ctx.policy` 公开内容扫描服务复用共享 DLP，与 Host `SendGate` 单一确认合流 |
| **模块 4 工作台与规则** | 中文搜索归一化、确定性规则与历史重算回执、稍后提醒、安全附件引用 | Obsidian/飞书外部同步字段、影子重放表与旧管线 | 邮件待办与知识卡片原生融入面板与主对话交接，按需对接企业生态底座 |
| **模块 5 企业生态联动** | 邮件上下文唤起 AI、发件人域名范围提示 | 剪贴板硬拷贝与外部 iframe `postMessage` 桥接 | 复用同底座 `forge-devops-workbench`、`forge-gitee` 公开只读服务与主对话草稿交接 |
| **模块 6 安全、同步与传输** | Coremail HTTP 协议契约、单次投递幂等与 `sent_unknown` 强证据对账、低频 `ping` 保活、退避抖动与低频 OAB 调度 | 自建浏览器/CDP 抓 Cookie、旧 `api-session.<shellId>.json`、旧 CLI 子进程 | 壳内 `auth-frame` 隔离窗取票 + 方案 P2（Host 受控层经 `ctx.credentials` 持会话发请求）+ IAM UserInfo `email` 映射绑定 + 零密码留存 + 共享 DLP + 零正文审计（详设见[模块 11](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)） |
| **模块 7 原生工具与 Skill** | 预算受控的 Agent 读模型与分页游标、防幻觉与发送安全指令 | 55 个零散 CLI 命令、手工 `send_commit` 绕过路径 | 收口为受策略审计的 `forge_mail_*` 原生工具面与随包 Skill，写授权严格由 UI 独占 |
| **模块 8/9 合同与存储** | 不可变草稿修订、`draftDigest` 强绑定、部分唯一索引防重投、显式绑定表 | Zy-Mail `v2.0.11`（`schema-v2.sql` 48 张表、含运行时辅助与迁移表共 54 张）中的历史迁移与双态兼容债务 | 收敛为统一 `STRICT` 增量架构：Stage 1 核心基表（模块 8）+ Stage 2–4 纯增量扩展（模块 9/10） |
| **模块 10 原生每日晨报** | `briefing-prep` 无模型确定性预处理、`daily-view-model` 纯函数层（倒金字塔 + P2 风险提级 + 6 级行动排序 + 期限冲突检测） | Obsidian 归档、飞书卡片 2.0、`lark-cli` 与 `patrol` 旧管线 | 经 M0-B 探针核验后，原生融合 DSH 定时调度、`ctx.llm`、主对话推送、宿主通知与 WebUI 晨报抽屉 |

## 2. 四阶段演进路线与一主十一子文档地图

所有 11 份子文档均为完整重构规划的正式组成，按交付阶段、前置门禁与成熟度分层治理。Stage 1 范围内若存在跨文档细则重叠，唯一以[模块 8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)为准。

| 阶段 | 阶段名称 | 归属文档 | 文档状态 | 前置门禁 | 交付目标 |
| --- | --- | --- | --- | --- | --- |
| **M0** | 桌面壳融合登录与配置前置 | [模块 6](xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md)、[模块 8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)、**[模块 11](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)（`040K`）** | **评审稿** | `services/forge-desktop` 壳内隔离登录窗 + `HELUO_RELEASE_CONFIG` 经完整 `mail` 配置链下发 `plugin.mail.*` + IAM `email` 映射 + 目标企业 Coremail 能力核验 | 落地 `auth-frame` 隔离窗取票、内部 IPC 交接、IAM UserInfo `email` 绑定邮箱一致性校验、主面板/设置页共享 `auth` 状态的原生连接旅程、零密码留存与 30 天信任分区；未通过前仅运行离线 M1，不启用实网 |
| **Stage 1（V1.0）** | 最小安全收发闭环 | `040`（本文件）、[模块 1](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md)（`040A`）、[模块 2](xiaoyuan-mail-native-integration/02-high-density-mailbox-and-reading-pane.md)（`040B`）、[模块 3](xiaoyuan-mail-native-integration/03-compose-and-approval-safety-console.md)（`040C`）、[模块 6](xiaoyuan-mail-native-integration/06-security-dlp-sync-and-verification.md)（`040F`）、**[模块 8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md)（`040H`，实施权威）**、[模块 11](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)（`040K`） | **评审稿** | M1 离线全量测试（含 M1-P 策略公开内容扫描端口）+ M0（M2 实网验收）；**随员工包交付**（未达正式默认启用红线前列入 `deploy/build.json` 的 `disabledExtensions` 默认禁用、按需启用） | 单账号列信、安全沙箱阅读、纯文本写信、14 级智能收件人、4.5s 延迟撤销、`SendGate` + 共享 DLP + 零正文审计、低频 `ping` 保活、最小持久化 |
| **Stage 1.5（V1.0.x）** | 对话轻交互与冲突治理 | [整合吸收统筹规划](../plans/2026-12-27-dsh-mail-absorption-master-plan.md)（`CORP-DSH-PLAN-051`）、[模块 1 §2.1](xiaoyuan-mail-native-integration/01-dsh-shell-tokens-and-navigation.md#21-stage-15-对话轻交互槽位与快捷键契约引用-corp-dsh-plan-051)（`040A`）、[模块 8 §12](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md#12-附录stage-15-增量接口契约引用-corp-dsh-plan-051)（`040H` 增量附录） | **评审稿** | 研发合入（A1–A4）与 Stage 2 设计并行无阻塞；`deploy/build.json` 默认启用切换（A5）严格晚于 M2 实机验收与 `ABS-01`–`ABS-05` 全绿 | 吸收 `dsh-mail` 对话胶囊（`conversation.input.left`）与轻浮窗（`shell.overlay`），共享单一 `MailSharedStore` 与 `POST /mail/v1/quick-summary`；落地安装期旧版冲突插件默认停用与运行期退让防重 |
| **Stage 2（V1.x）** | 原生智能增强（每日晨报） | [模块 10](xiaoyuan-mail-native-integration/10-native-daily-briefing.md)（`040J`） | **评审稿**（确定性晨报与 `#1430` 跨信关联渲染已离线实装；定时实现待目标复测） | 依赖 Stage 1 + **M0-B 宿主能力探针**（可复跑脚本已随 `#1429` 入库，待批准目标版本复测与 `040J-Q2` 模型配额确认） | 无模型确定性预处理 + `daily-view-model` 统一视图 + 只读工具与 WebUI 晨报抽屉（彻底剥离 Obsidian/飞书） |
| **Stage 3（V2.0）** | 个人工作台与生态联动 | [模块 4](xiaoyuan-mail-native-integration/04-knowledge-workbench-and-priority-rules.md)（`040D`）、[模块 5](xiaoyuan-mail-native-integration/05-native-ecosystem-linkages.md)（`040E`） | **评审稿** | 依赖 Stage 1；附件缓存、主对话交接、peer 只读服务与企业大邮箱 FTS5 逐项过安全与宿主核验门禁 | 承接今日工作台、待办、知识卡片、附件引用、本地检索、确定性规则与 DOP/Gitee 只读联动 |
| **Stage 4（V2.x）** | 原生 Agent 工具与 Skill | [模块 7](xiaoyuan-mail-native-integration/07-native-tools-and-agent-skills.md)（`040G`） | **评审稿** | 依赖 Stage 1/3；收敛为 7 个只读原生工具 + UI 独占写回 + `CORP-DSH-ENG-006` 常驻上下文门禁（无需扩展 `forge-policy` 写动作目录） | 替代旧 `zy-mail` CLI 55 命令，收口为只读原生工具面与冷热分层随包 Skill |
| **贯通全阶段** | 统一 SQLite 数据架构 | [模块 9](xiaoyuan-mail-native-integration/09-sqlite-data-model.md)（`040I`） | **草案**（演进蓝图；Stage 1 以模块 8 DDL 为准） | `CORP-DSH-ENG-004` + 目标运行态 `node:sqlite`/FTS5 核验 | 统一全阶段表命名、`account_id` 隔离、`STRICT` 约束与纯增量迁移路径 |
| **UX 深化** | 全栈体验优化与宿主表面收敛 | [体验优化设计与差距分析](xiaoyuan-mail-dsh-ux-optimization.md)（`046`） | **评审稿** | 依赖 Stage 1–4 后端与核心视图基座；待代码 PR 迭代与实机双主题验收 | 对照独立端 `Opt-01`–`Opt-19` 与实机观测差距，收敛 DSH 四表面交互、新增 `--fmail-*` 公共语义 Token 与 Stitch `2902248921727723040`（`03` / `F1`–`F16`）目标设计基线 |
| **体验全景** | 离线交互原型 | [coremail-native-migration-demo.html](../assets/coremail-native-migration-demo.html) | **全阶段体验走查原型** | 全量脱敏 + 阶段徽标标注 | 直观展示 Stage 1–4 目标体验与信息密度，不作为单阶段实现承诺 |

## 3. 核心架构与安全闭环（Stage 1 基线与演进主干）

### 3.1 分层链路

```text
多文件 React+TSX+CSS（.fmail-*，esbuild 打包至 lib/client.js）
  ──▶ Host HTTP 路由（/mail/v1，逐请求校验 IAM 与账号作用域）
        ──▶ Stage 1 领域服务（SendGate / SendCoordinator / Drafts / ContactsRanking / OabSync / Protected / SpamAuthority / MailDlp / Settings）
              ──▶ 统一 SQLite（STRICT + WAL + foreign_keys） + TransportPort
                    ──▶ 桌面壳隔离登录桥（M0）+ Host 受控传输层 host-coremail（M2） ──▶ Coremail
```

Stage 1.5 与 Stage 2–4 均在上述主干上纯增量挂载：Stage 1.5 在同一前端 `MailSharedStore` 上形成**双交互面**（侧栏工作台主面板 + `conversation.input.left` / `shell.overlay` 对话轻交互面），消费 `POST /mail/v1/quick-summary` 与 `/bootstrap` `legacyConflict` 动态探测（沿用 SQLite v1 零 Schema 变更）；Stage 2 接入 `BriefingCoordinator` 与经 M0-B 核验的宿主定时/主对话/`ctx.llm` 能力；Stage 3 接入工作台与可选 peer 只读服务；Stage 4 在 5 项安全门禁通过后挂载 `ctx.tools.register` 与随包 `ctx.skills`。

### 3.2 垃圾权威、共享 DLP 与发信状态机

- **唯一垃圾权威（`SpamAuthority`）**：仅依据服务端受信任 `folderRole` 或显式分类写入 `spam_state`（`clean` / `spam` / `unknown`）。`spam` 禁用回复与转发；`unknown` 允许只读阅读并在显式“未判级”警示下手动写信，绝不进入非垃圾视图、收件人历史提取或 Stage 2–4 晨报/索引链路。
- **共享引擎 DLP（`MailDlp`）**：每次发信前从库重建完整草稿快照（含 `subject`、`text`、净化 `html`、附件名及 `<= 256 KB` UTF-8 可读附件正文），经底座公开的 `ctx.policy.contentScanInfo()`/`ctx.policy.scanContent()` 执行扫描（当前 `maxPayloadBytes = 262144`）；邮件插件不导入 `@heluo/forge-core-policy` 子路径，也不声明该内件依赖。`scanContent` 返回 `invalid`/`unavailable`、`hard` 或任一 `skipped`（`binary-skipped`/`truncated`/`redaction-unknown`）均执行 fail-closed 阻断；`confirm` 与受保护收件人合并进入唯一 `mail_send_confirmation`，仅经 `POST /confirmations/:id/confirm` 单次消费建作业。
- **单次投递与防休眠补发**：`pending_undo → ready → sending → sent | failed_known | sent_unknown`。草稿在存在有效/已发作业时锁定；`ready` 领取前校验 `dispatch_before` 并实时复核 IAM/绑定/策略版本，不通过转 `failed_known`；重启时遗留 `sending` 投影为 `sent_unknown`（永不自动重投），未领取 `pending_undo`/`ready` 转 `expired_unsent`。详细 DDL、错误码与状态机见[模块 8 §5–§8](xiaoyuan-mail-native-integration/08-v1-implementation-contract.md#5-stage-1-host-apictxwebserver-下相对前缀-mailv1)。

## 4. 离线交互原型与当前验证边界

- **全阶段体验走查原型与目标 UX 基线**：[coremail-native-migration-demo.html](../assets/coremail-native-migration-demo.html) 已完成敏感信息脱敏、移除违背 M0 红线的插件内密码弹窗，并在界面顶栏与帮助区标注各能力所属阶段（Stage 1 / Stage 2 / Stage 3 / Stage 4）。全栈 UX 深化设计、新增 `--fmail-*` 公共语义 Token 映射及 Stitch `2902248921727723040`（`03` 实测基线与 `F1`–`F16` 目标屏）见[体验优化设计与差距分析](xiaoyuan-mail-dsh-ux-optimization.md)（`CORP-DSH-DESIGN-046`），上述原型与设计基线用于走查信息密度与指导后续代码迭代，不直接构成实机已交付承诺。
- **验证边界**：`@heluo/forge-plugin-mail` 已完成离线单测/集成/契约测试（含 SQLite v9、云端已删邮件/附件识别与本地摘要降级及同步后后台渐进正文缓存 `#1438`、Coremail 会话过期/离线时的本地只读工作台降级模式 `#1442`/`#1444`、本机受控附件缓存与流式落盘、零外部依赖 DOCX/XLSX/PPTX/CSV/Markdown 只读预览与多附件 ZIP 打包导出、安全 HTML 富文本与草稿附件暂存、双模式沙箱与防 DNS rebinding 外部图片代理、晨报抽屉跨信关联渲染 `#1430` 及 `M4`/`M5`/`M7`/`M10` 验收回归）、全量静态与 CSS/架构/常驻上下文守卫（812 / 1000 tokens），以及基于 `dev/mock-host.ts` 内存模拟接口的本地无头 Playwright Chromium 双主题交互与布局验证（`1280×800` 阅读区净宽占比 `72.1%`、`1440×900` 占比 `72.8%`、`≥ 6` 行邮件摘要、零横向溢出、`480px` 紧凑分栏）。桌面端主进程流式附件下载（`stream-download`、`<= 2 GB`）、`kind: 'trs-preflight'` 预检、原生文件动作（`open`/`reveal`/`save-as`）与 `kind: 'upload'`（`<= 26 MB`）上传代理均已实现并通过离线单测，`kind: 'binary'` 全量 `base64` 缓冲已退役。真实企业 IAM 与 Coremail M2 实机联调、桌面端流式下载/原生文件动作与上传代理重建 `.app` 与企业实机验收、M0-B 宿主定时/推送/LLM 探针及真实桌面宿主目视验收仍待完成，不得以离线或模拟预览替代企业实机证据。

## 5. 待确认表

| 编号 | 具体问题 | 回答责任方 | 截止门禁 |
| --- | --- | --- | --- |
| `040-Q1` | 桌面壳融合登录与保活架构已由[模块 11](xiaoyuan-mail-native-integration/11-desktop-auth-and-session-bridge.md)（`040K`）定稿；待核验项收窄为目标企业 Coremail 能力清单（`folderRole`、Sent 关联查询、OAB 只读）、分网单/双地址（`040K-Q1`）、目标企业 IAM `email` 映射（`040K-Q3`）及 `ping`/30 天信任 Cookie 实测行为（`040K-Q2`） | 邮件运维团队 / 桌面壳组 | Stage 1 M0 / M2 准出前 |
| `040-Q2` | M0-B 宿主能力探针结果（锁定 `.dsh-version` 及 `CORP-DSH-PLAN-052` 批准目标下原生定时调度、会话投递、桌面通知与 `ctx.llm` 配额口径；脚本已随 `#1429` 入库） | 小原 Work 宿主平台组 | 开放定时调度与主动推送实现前 |
| `040-Q3` | 目标运行态 `node:sqlite` 与 `FTS5` 企业真实大邮箱可用性，以及 Stage 3/4 跨插件 peer 只读授权排期 | DSH 平台组 / 策略组 | Stage 3 / Stage 4 企业联调与默认启用前 |
| `040-Q4` | M1-P 策略服务公开内容扫描端口（`ctx.policy.contentScanInfo`/`scanContent`/`redactExcerpt`）的落地排期与策略组评审 | 策略与审计组 | Stage 1 M1 DLP 开工前 |
