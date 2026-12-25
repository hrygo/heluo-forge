# DOP 工作台插件详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-028 |
| 文档名称 | DOP 工作台插件详细设计 |
| 版本 | V0.3.7 |
| 文档状态 | 草案 |
| 密级 | 内部 |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组 |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-22 |
| 门禁 | G1 接口事实；G2 策略与基线兼容性核验 |
| 模块状态 | 可用（`src/shared/` 基础设施 + `brand-profile.mjs` 企业品牌与 `uiLabels` 动态档案 + `src/domains/{overview,requirement,dev}/` 分域隔离 + `// §6.1`–`// §6.8` 前端 6 域与交付卡片注册 + `IMPLEMENTED_DOMAINS` 开放「需求、研发」与 `EXPOSED_DOMAINS` 默认展示「需求、研发、交付、洞察」4 域页签且隐藏「项目、测试」占位、研发域四角色用户故事与缩进系统变更父子卡片及复用 `/api/forge-devops/prompt` 链路一键开始开发、连接配置静默继承，12 个工作台工具、随包 `req-clarify` Skill 与 2 份业务需求 `.template.json` + 22-part 脱敏 `.ooxml-shell.json` 模板壳及动态目录/原生图示渲染、支持分段草稿累加与渲染的 `doc-renderer.mjs`、`doc-inspector.mjs` 只读解析与抽图、顶栏轻量化分队选择器 `wb-team-select`、需求 5 阶段与项目进展 3×3 S 型流优化及静态 KPI/进行中胶囊零悬停收敛、工作台自管 5 秒自消 `notice` 提示、四层内网切换与可选 `ekb` 环境变量注入、可视化连接配置与实测外链闭环；含隔离基线 DSH 与进程外挡板验证，待基线实机与内网 DOP/RDP/AIC 验收） |

> 编制依据：基于 [总体架构](../../architecture/platform-architecture.md)、[需求与场景基线](../../requirements/requirements-baseline.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md) 及 [工作台数据与模拟契约](../../contracts/devops-workbench-contract.md) 起草；结合内网 DOP 前端逆向与 HTTP 探针样本确认真实 HTTP 接口、统一基准域分发、DOP/RDP 双轨鉴权、`uam_myProfile` 轻量化分队投影及 `doc-brand-profile` 品牌接口，并按仓库零内置 Mock 规范定版（外网独立挡板位于 `scripts/probe/mock-dop-server.mjs`）；对齐 P0-1~P0-5 外链与三大进展板精准跳转路由（仅 5 个进行中阶段节点直跳 `/dop/asd/listmode`，`inProgress` 汇总胶囊与其余无跳转目标指标保持静态只读展示）、纯数组公告、迭代路径 `/asd/api/sprint/<sprintId>/issue/list` 与 ITSM 换票 `/odo/api/online/process/url`，并收口为纯企业 IAM 认证、面向全流程的「DOP 工作台」、四层内网快速切换（本机覆写 > 包配置 > 环境变量 `FORGE_DEVOPS_DOP_ENDPOINT` / `FORGE_DEVOPS_TIMEOUT_MS` > 安装期判定的网络区域入口，兼容 `ekb` 独立配置）与 `docs/DETAIL.zh.md` 详情文档。需求域的多轮澄清、知识库 RAG 检索、DOP 需求附件下载、模板壳与对话流交付卡片详情另见 [需求多轮澄清与文档交付详细设计](forge-devops-workbench-req-clarify.md)（`CORP-DSH-DESIGN-028A`）；二期多域并行开发边界、SOP 与审查避坑见 [DOP 工作台多人并行开发规约与代码审查避坑指南](forge-devops-workbench-dev-guide.md)（`CORP-DSH-DESIGN-028B`）。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[设计索引](../README.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[SQLite 存储扩展规范](../../engineering/sqlite-storage-conventions.md)、[工作台数据与模拟契约](../../contracts/devops-workbench-contract.md)、[需求多轮澄清与文档交付详设](forge-devops-workbench-req-clarify.md)、[多人并行开发规约](forge-devops-workbench-dev-guide.md)、[DevOps 插件设计](forge-devops.md)、[企业研发套件设计](forge-engineering.md)。

## 1. 结论

`@heluo/forge-plugin-devops-workbench`（「DOP 工作台」）作为依赖同 profile 企业底座的 DSH 插件（Host 后端 + Browser 单文件客户端 `client.js`），独立打包，也作为桌面扩展 `devops-workbench` 随员工包交付，在不修改任何 DSH 核心文件的前提下，在右侧多页签侧栏提供常驻研发协同工作台（覆盖需求、项目、研发、测试、交付/CICD 与洞察 6 域全流程）。插件本体**零内置 Mock、零测试夹具、零 Mock 开关**，Host 后端仅配置单一 DOP 服务基准地址 `apiBaseUrl`（纯 IAM 认证），并发直调 DOP 域、RDP `/rdp/vpgatway/**` 与品牌接口 `/aic/api/workbench/doc-brand-profile` 聚合 7 路待办、三大进展板（仅带有效平台跳转 URL 的需求 5 阶段节点与排期/故事状态/项目里程碑启用 `.heluo-wb-clickable` 与悬停动效，`inProgress` 汇总胶囊与其余无跳转目标的统计数字保持静态只读展示，U 型/S 型流点亮与悬停节点采用基于 `--wb-surface` 的不透明背景防轨道透视，主按钮悬停锁定高对比前景色）与「需求」页签上下文（提供默认激活的只读「我的需求文档」子页签——含「我负责的 / 分给我的 / 全部」三视角、「需求平台 ↗」外链、名称搜索、版本/状态/类型/负责人/部门卡片及分页加载更多——以及「我的需求」「我的用户故事」）；顶部提供「待办[N]▾」、基于 `myProfile` 轻量化全量 `teams` 投影的分队下拉框（默认/归属分队置顶，每项展示分队名、「默认」「归属」徽标与所属小组 `parentName`，超 8 项支持按分队名/小组名本地搜索，默认选中 `defaultTeamId` 并经 `activeTeamId` 持久化，透传 `activeTeam` 给各领域）与「⚙ 定制」，客户端所有用户可见称呼统一采用 `DOP` / `RDP` 且支持经 `brandStore` 响应 `uiLabels` 动态更新，同时按需复用 `@heluo/forge-plugin-devops`（`dop`）、`@heluo/forge-plugin-gitee`（`gh`）、`@heluo/forge-core-iam` 与 `@heluo/forge-core-policy` 已有能力；内网 DOP MCP 仅留作主对话大模型的可选扩展（由 DSH `dsh-mcp-client` 独立挂载）。一期工作台交互严格收敛为生成标准化工程提示词并填入新会话或当前会话草稿箱（默认开启新会话并同步挂载本地附件，绝不调用 `send()`/`submit()`），外网开发通过进程外独立挡板 `mock-dop-server.mjs` 完成全链路联调。

## 2. 目标与非目标

- 目标：
  - 点击 DSH 左侧侧栏入口时，在右侧多页签工作区新增或聚焦「DOP 工作台」页签（`sidebarRight`），与其他右侧页签（文件预览、Browser 等）并行存在而不打断当前主对话画布；并在跨会话新建时自动保持右侧工作台开启。
  - 在 Host 端实现基于单一网关的 DOP（裸 `Authorization` 头 + 403 处理）与 RMP/RDP（`/sso` 换 `_tk` + 12h 内存缓存 + `Bearer <_tk>` + 表单提交 + 401 自动续换）双轨客户端、7 路待办并发与局部超时降级、`uam_myProfile` 超大响应白名单投影缓存及个人定制持久化。
  - 严格对齐 `@heluo/forge-core-iam` 零内置 Mock 架构规范与 [DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md) P1–P9，物理杜绝内网环境使用假数据，外网通过进程外挡板 1:1 仿真测试。
- 非目标：
  - 严格不修改、不覆盖、不通过运行时猴子补丁篡改 DSH 核心布局、多页签容器或会话内核代码。
  - 不调用冗余团队列表接口（`/uam/api/team/list`、`/uam/api/group/list`）且拒绝历史 `squadId`/`activeSquadId`/`teamId` 遗留字段；不向工作台插件包内嵌入任何模拟数据、测试夹具或 Mock 切换开关。
  - 不用 MCP 协议承担工作台侧边栏的高频看板/待办轮询取数；一期不实现「项目」「研发」「测试」「交付（CICD）」「洞察」五个待定页签。
  - 一期不提供从工作台自动向模型发送消息（`send()`）或直接向需求/代码/测试平台提交变更写请求的能力；不复制 `dop`/`gh` CLI 解析器或 `@heluo/forge-core-iam` OAuth 实现。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| [需求基线](../../requirements/requirements-baseline.md) §2.3 / N7 | 支撑与约束 | 聚焦开发工作台与需求/故事工程流；严格遵守不修改 DSH 核心代码（N7） |
| 右栏多页签并行交互 | 新增核心体验 | 点击左侧动作栏即追加并定位右侧工作台页签，支持独立关闭与切换焦点 |
| 一期提示词工程边界 | 安全收敛 | 卡片快捷动作仅生成提示词交由人机二次确认，不越权写上游平台 |
| [工作台契约](../../contracts/devops-workbench-contract.md) §6 | 零内置 Mock 闭环 | 插件零 Mock 代码，外网联调复用 `scripts/probe/mock-dop-server.mjs` 与 `mock-iam-gateway.mjs` |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@deepseek-ai/dsh` 宿主（`slots`/`locale`） | 运行时宿主 | 见 [.dsh-version](../../../.dsh-version) | 无法装载插件，Host 启动阶段显式报依赖缺失 |
| 宿主右侧页签服务（`sidebarRight` / `sidebarRightTabs`） | 宿主可选 UI seam | 待在基线宿主核验 | 若基线版本未提供，按 §8 显式降级为 `shell.overlay` 侧拉面板或弹窗并提示兼容受限 |
| 宿主会话服务（`conversation`） | 宿主可选 seam | 待在基线宿主核验 | 若未挂载，提示词生成确认后降级为高亮预览 + 一键复制到剪贴板 |
| [企业底座 `@heluo/forge-enterprise-bundle`](forge-enterprise.md) | 非可选 peer + Cordis 装配门 | 源码 `workspace:*`，制品依赖精确版本 | 缺失、未选择、版本不匹配或服务不可用时不装入工作台 |
| `iam` | 底座内件提供的唯一认证源 | 同一 profile | 工作台已挂载但未登录时显示 `UNAUTHORIZED`，引导前往「设置 → 企业账号」；无静态凭据模式 |
| `@heluo/forge-plugin-devops` / `@heluo/forge-plugin-gitee` | 可选扩展能力复用 | 同一底座版本 | 仅经公开导出或约定接口边界衔接；缺失时系统变更拓展卡片灰化并标注不可用原因，零深导入源码 |
| `policy` | 底座提供的共享策略 | 同一 profile | 工作台遵守输入与外发约束，不自行装入策略副本 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | Host 插件 + Client 插件（包 `@heluo/forge-plugin-devops-workbench`：作为桌面扩展 `devops-workbench` 随员工包交付，两个网络都装，也可单独安装；必接入同一 profile 精确匹配的企业底座，可另选研发套件） |
| 运行位置 | 本机 Host（Node.js 聚数/HTTP 双轨客户端/RMP `/sso` 会话管理/同源路由/偏好存储） + 浏览器端单文件 `client.js` |
| 目标 DSH 与 SDK | 随仓库根 [.dsh-version](../../../.dsh-version)（右侧多页签 `sidebarRightTabs`/`sidebarRight` 与会话输入 `conversation` 接口于 2026-11-25 依据本地 0.2.2-rc.3 实测核验，基线版本兼容待实机复核） |
| 使用的 seam 或服务 | 左侧主入口 `sidebar.panellist`（`order: 20`，紧接「自动化任务」正下方，联动 `layout.panelInfo` 切换并先 `selectPanel(null)` + 等待 `sidebarRight.mounted` 挂载再 `openTab` 防误弹抽屉；旧基线无 `layout` 时自动回退 `sidebar.footer.action`）、插件详情页配置槽 `plugins.bundle.config`、右侧页签注册 `sidebarRightTabs.register` / `sidebarRight.openTab`、页签渲染槽位 `slots.inject('sidebar.right.pane.tab', ...)`、会话草稿与新会话工作区初始化 `conversation.input` / `uiWorkspace.openWorkspace` / `conversation.createDrafts`（回退 `sessionInput`）、Host 工具挂载 `tools.register`（12 个 `forge_workbench_*` 工具，含 10 个只读/解析工具、1 个确定性渲染工具与 1 个产物校验登记工具，联动内置 `ask_user_question`）、可选 `skills` 随包注册、`uiConversation.events` / `conversation.chat.turnTail` / `tool.call.toolview` / `fileActions` / `remote.workspaceFiles`、外部详情直跳 `window.open(..., '_blank', 'noopener,noreferrer')`、同源 HTTP 端点 `/api/forge-devops-workbench/*`、Host 服务 `iam`/`credentials`/`sqlite` |
| 不修改的核心 | `@deepseek-ai/dsh` 内核、`dsh-client-ui-sidebar`、`dsh-client-ui-sidebar-right`、`dsh-client-ui-conversation`、`dsh-mcp-client` 与全部上游前端构建产物 |

### 4.1 内部架构分轴（遵循 CORP-DSH-ENG-003，零内置 Mock，单向分层）

后端严格遵守单向依赖方向：**`src/shared/`（公共基础设施） ← `src/domains/<domain>/`（完全隔离的业务域） ← 顶层注册/装配入口**，并通过 `test/service-structure.test.mjs` 守卫（P2 / P9）防止装配点膨胀或域间横向直接耦合：

| 目录 / 文件 | 归属轴 | 职责边界 |
|---|---|---|
| `client.js` | Browser 单文件 UI（P1） | 唯一浏览器入口：零相对 ESM 导入，带 `// §1`–`// §5`、`// §5.5` Shared Modals、`// §6.1`–`// §6.6` 分域独占视图锚点、`// §6.7` `DOMAIN_VIEW_RENDERERS` 注册表、`// §6.8` 对话交付卡片与过程行锚点及 `// §7`–`// §8`；仅通过 `require('react')` 获取宿主 React 实例；用正交的 `IMPLEMENTED_DOMAINS`（`['requirement', 'dev']`）与 `EXPOSED_DOMAINS`（`['requirement', 'dev', 'delivery', 'insight']`）分离已实现域与开放展示页签，在页签栏与定制弹窗中展示「需求、研发、交付、洞察」并继续隐藏「项目、测试」，点击未实现开放域仅渲染只读二期占位卡片而不发起上游请求，正常态静默继承连接配置不向 `settings.section` 叠加表单；草稿箱写入反馈统一由工作台 `notice` 横幅展示并于 5 秒后自动清除，不调用宿主持久 `notify('info', ...)` |
| `src/index.mjs` | Host Cordis 装配 | `inject = []` 声明与生命周期编排，动态绑定 `iam` / `connection` / `devops` / `gitee` / `webServer` / `tools` / `skills`（兼顾严格 `inject` 代理），挂载运行时连接配置、偏好库、服务门面、随包 `req-clarify` Skill、同源 HTTP 路由与 12 个工具，销毁时回收资源 |
| `src/service.mjs` | 无状态薄装配门面（P2） | **零可变状态变量**：仅装配 `cliBridge`、`src/shared/session-runtime.mjs` 与各业务域实例（`domains/overview`、`domains/requirement`），汇总暴露工作台服务 API 与提示词分派表 |
| `src/http.mjs` | 同源 HTTP 路由聚合器 | 挂载 `/api/forge-devops-workbench/*`，接入宿主 `connection` 同源鉴权与 `x-forge-workbench-request: 1` 头校验，声明共享核心路由并汇总各领域 `routes.mjs` |
| `src/tools.mjs` / `portal-links.mjs` / `prompt-builder.mjs` | 顶层域能力注册聚合 | 分别聚合各 `src/domains/<domain>/{tools,links,prompts}.mjs`，向外保持统一工具名（12 个）、外链生成器（经 `shared/url-safety.mjs`）与提示词入口 |
| `src/shared/session-runtime.mjs` | 核心运行时与会话状态轴（P2） | 唯一持有配置、端点诊断、IAM 无参 `getAccessToken()` 解析、`myProfile` 轻量化投影缓存、`brand-profile` 客户端缓存、`AbortController` 跟踪、偏好读写（含 `activeTeamId` 与 `resolveActiveTeam`）及变更/卸载钩子的核心模块；绝不反向导入任何 `domains/*` |
| `src/shared/brand-profile.mjs` | 企业文档品牌档案客户端 | 消费 `GET /aic/api/workbench/doc-brand-profile`，校验 PNG 魔数与 `sha256`（<=512 KiB），按端点缓存并支持 `uiLabels` 动态标签，向 `bootstrap` 下发非二进制 `brand` 摘要（失败静默降级至中性默认值） |
| `src/shared/dop-client.mjs` | DOP 域通用裸头客户端 | 封装 `/uam\|asd\|ppm\|bpm\|odo\|tmp/api/**` 通用 `requestDop()` 与 `myProfile` 白名单投影：注入裸 `Authorization` 头（无 `Bearer `）、投影轻量化 `teams`（剥离 `roles`/`permissions`）并推导 `defaultTeamId`、处理 HTTP `403 Access Denied` 刷新重试 1 次、拦截 HTML/JSON 漂移 |
| `src/shared/rmp-sso.mjs` | RDP 域 SSO 与通用客户端 | 面向 `/rdp/vpgatway/**`：调用 `/sso` 取 302 `_tk` 并按用户隔离缓存（TTL ≤ 11.5h）、注入 `Authorization: Bearer <_tk>`、支持 `x-www-form-urlencoded` 传参、`401` 重换 1 次，并暴露 `request()` 供新域扩展 |
| `src/shared/{config,runtime-config,preferences,errors,cli-bridge,url-safety,prompt-utils,tool-helpers}.mjs` | 公共底座基元 | 配置校验与统一环境变量解析（复用 `FORGE_DEVOPS_DOP_ENDPOINT` / `FORGE_DEVOPS_TIMEOUT_MS`，支持 `ekb` 与 `HELUO_EKB_*` 双轨注入）、2 个非敏参数本地持久化、`rolePreset`/布局/分队（`activeTeamId`）偏好存储（`DEFAULT_PREFERENCES` 与 4 组 `ROLE_PRESETS` 默认展示 `DEFAULT_VISIBLE_DOMAINS` = `['requirement', 'dev', 'delivery', 'insight']`，保留 6 域 `DOMAIN_KEYS`/`domainOrder` schema 并通过 `LEGACY_DOMAIN_ALIASES` 将历史 `efficiency` 平滑迁移至 `insight`、对历史单域内置预设读时自动升级至最新展示域且保留 `custom` 手工选择；仍拒 `squadId`/`activeSquadId`/`teamId`）、统一错误信封、`cliBridge` 公开复用、HTML 清洗与 UTF-8 16 KiB 安全裁剪 |
| `src/domains/overview/` | 总览业务域（5 模块） | `api.mjs` / `links.mjs` / `service.mjs` / `routes.mjs` / `tools.mjs`：聚合顶部 7 路并发待办、三大进展板（仅需求 5 阶段节点直跳 `/dop/asd/listmode`，`inProgress` 汇总胶囊与其余无跳转 KPI 返回空串并保持静态零悬停，分路超时降级与 Last-Request-Wins 去抖）、`/summary`、`/itsm/open-url` 与 `forge_workbench_todo_summary` |
| `src/domains/requirement/` | 需求业务域（核心子模块 + `skills/req-clarify/` + `assets/templates/`） | `api.mjs` / `kb-api.mjs` / `attachment-stage.mjs` / `doc-inspector.mjs` / `template-store.mjs` / `ooxml.mjs` / `doc-renderer.mjs` / `deliverable.mjs` / `req-clarify-skill.mjs` / `links.mjs` / `prompts.mjs` / `service.mjs` / `routes.mjs` / `tools.mjs`：封装我的需求/故事列表、RDP 文档检索与大纲正文读取、知识库 EKB/代理双轨检索、DOP 需求附件暂存、`.docx`/`.pdf` 分章节解析与内嵌图隔离抽取、固定语义模板与脱敏 `.ooxml-shell.json` 壳 + 品牌档案渲染（支持 `stage: 'append' \| 'render'` 与 `draftId` 分段草稿累加）及产物校验登记、5 类提示词模板（含 `req.clarify.start`）、`/requirements*` & `/rmp/*` & `/templates` & `/deliverables/:deliveryId/download` 路由与 11 个需求域模型工具（9 只读 + 1 确定性渲染 + 1 交付校验，详情见 [CORP-DSH-DESIGN-028A](forge-devops-workbench-req-clarify.md)） |
| `src/domains/dev/` | 研发业务域（4 模块） | `api.mjs` / `links.mjs` / `service.mjs` / `routes.mjs`：封装四角色用户故事列表及计数聚合（`assignedToMe` / `managedByMe` / `acceptanceByMe` / `createdByMe`）、故事下挂系统变更纯数组查询、变更模式字典单飞缓存与主办/辅办故事及系统变更安全外链；前端 `// §6.3 Dev Domain` 以窄父卡（故事）+ 左缩进子卡（系统变更）呈现，支持本地轻量筛选、非互斥懒加载展开与「开始开发」直接复用 `/api/forge-devops/prompt` 模板链路覆盖写入当前草稿箱（未安装 `@heluo/forge-plugin-devops` 时显式提示），不新增模型工具与平台写接口 |

## 5. 接口与配置

详细 HTTP 路由清单、请求/响应样例与错误码枚举以 [工作台数据、鉴权、工具与离线模拟契约](../../contracts/devops-workbench-contract.md) 为唯一真源，此处仅声明本模块插件配置与同源前端路由边界：

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `enabled` | `boolean` | `true` | 否 | 控制工作台插件是否向左侧动作槽位与右侧多页签栏注册入口 |
| `apiBaseUrl` | `string` | `""` | 是（启用时） | 企业 DOP 服务基准地址（示例占位 `https://dop.corp.example`，同时承载 DOP 与 `/rdp/vpgatway/**`）；按「本机连接配置覆写 > 插件配置 > 环境变量 `FORGE_DEVOPS_DOP_ENDPOINT` > 安装期判定的网络区域入口」生效，四者皆无则 Fail-Closed 不发起请求 |
| `authMode` | `'iam'` | `'iam'` | 否 | 统一企业认证模式：固定为 `'iam'`（自动复用 `@heluo/forge-core-iam` 会话），拒绝 `credential`/`mock` 模式 |
| `requestTimeoutMs` | `number` | `10000` | 否 | 单次上游 HTTP API 请求上限毫秒数（1,000–60,000），可复用 `FORGE_DEVOPS_TIMEOUT_MS` 覆盖 |
| `ekb` | `object` | `undefined` | 否 | 可选非敏知识库直连配置（含 `tenantId`、`appId`、`userId`、`requirementKbIds`、`architectureKbIds`、`ipPort`、`minScore`）；也可通过 `HELUO_EKB_*` 环境变量在企业内网运行期注入 |

视觉防混淆提示（非开关）：当 `apiBaseUrl` 主机为 `127.0.0.1` 或 `localhost` 时，`/bootstrap` 响应向前端透出 `isLoopbackEndpoint: true`，UI 顶栏据此渲染只读徽标「当前连接本地联调端点」，不改变插件任何数据请求逻辑。

**网络区域入口**：企业底座把员工安装器在安装时判定的网络区域放在 `forgeEnterpriseBase` 的 `network` 字段上，其中 `entry` 是当前区域（`dev` 或 `office`）已校验的 DOP 入口（[企业账号与模型组合包详细设计 §5.1.8](forge-enterprise.md#518-安装期网络区域记录)）。前三层都没有给出地址时，工作台取 `entry` 作为生效地址，来源记为 `network-zone`，取数、RMP 换票、外链与提示词取数都发往该入口；本机覆写、插件配置或环境变量给出的地址原样优先。区域未判定（无记录或记录不可信）或底座未就绪时保持未配置，按 Fail-Closed 引导，不补默认地址。底座晚于工作台就绪时在它公布区域的那一刻重算生效地址，撤回时回到未配置；区域入口没变不重建客户端。入口只来自底座公布的记录，工作台不派生、不对多个地址竞速，员工令牌只随请求发往该入口。判定规则、各中间文件的示例与各方的读法见[安装期网络区域判定与消费机制](../../architecture/network-zone.md)。

证据：`test/network-zone.test.mjs` 覆盖取值规则（入口的合法性只在底座校验一次）、四层优先级下的实际请求目的地、底座晚到与撤回、环境变量优先；真实双网环境待验。

### 5.1 浏览器半同源 HTTP 接口面

所有前端请求均由 `client.js` 发往同源 `/api/forge-devops-workbench/*` 端点并强制携带自定义防 CSRF 请求头 `x-forge-workbench-request: 1`：

- `GET /api/forge-devops-workbench/bootstrap`：返回裁剪投影后的个人非敏档案（`loginCode`、`name`、`dashboardId`、`simulating`、轻量化 `teams` 数组及 `defaultTeamId`）、解析出的 `activeTeam`、个人定制偏好（含 `activeTeamId`）、非二进制品牌摘要 `brand`（含 `orgShortName`、`uiLabels` 与 `hasLogoPng`，供前端 `brandStore` 实时刷新平台称呼）、当前鉴权状态与 `isLoopbackEndpoint` 提示标识。
- `GET /api/forge-devops-workbench/config` & `PUT /api/forge-devops-workbench/config`：读取、可视化修改并持久化非敏感连接配置（`apiBaseUrl`、`requestTimeoutMs`）及来源诊断（`configSource`/`inheritedEnvKey`/`networkZone`），支持 `{ resetToDefault: true }` 清除覆写、回退至插件配置、环境变量或网络区域入口并即时重载内存客户端与缓存。`configSource` 取 `local-override`、`plugin-config`、`env`、`network-zone` 或 `unconfigured`；`networkZone` 回报底座公布的区域，区域未判定或记录不可信时为空。
- `GET /api/forge-devops-workbench/itsm/open-url?wjbiid=<id>`：向DOP `/odo/api/online/process/url` 换取单条 ITSM 工单实时免密链接（经 `sanitizePortalUrl` 过滤），失败时安全回退模板 URL。
- `GET /api/forge-devops-workbench/summary?reqView=manager|business&implView=responsible|participate|creator&projView=responsible|participant&refresh=0|1`：在 Host 并发调 7 路待办与 5 路进展板 API 并聚合返回（含三大进展板各数字与阶段节点的可点击 `links` 映射）；单路超时时在 `partialErrors` 标记局部失败而不崩溃整页。
- `GET /api/forge-devops-workbench/requirements?view=managedByMe|acceptanceByMe|appliedByMe|participantHasMe&search=<kw>&pageNum=1&pageSize=20`：调用 `commonDashboard/requirement/query`、`issue/myIssue/list` 等返回「我的需求」「我的用户故事」列表。
- `GET /api/forge-devops-workbench/requirements/:id/attachments`：返回指定 DOP 需求关联的附件清单供前端参考资料选择联动展开。
- `GET /api/forge-devops-workbench/dev/stories?role=assignedToMe|managedByMe|acceptanceByMe|createdByMe&includeRoleCounts=1`：按角色拉取当前员工的研发用户故事列表（含主办/辅办类型、状态、延期标识与平台外链）及四角色计数。
- `GET /api/forge-devops-workbench/dev/stories/:storyId/changes`：懒加载指定故事下挂的系统变更列表（纯数组契约，支持合法空态 `[]` 及变更详情安全外链）。
- `GET /api/forge-devops-workbench/dev/changes/:changeId/detail?storyId=<id>`：按需读取单条系统变更详情（`/asd/api/systemChange/one/:id`）并可选聚合所属故事验收标准（`/asd/api/story/one/:id` `storyAC`），清洗富文本为纯文本，将存量 `description` 归位为「系统变更 AC」并把所属故事 `storyAC` 作为可折叠对照区，供「验收标准」弹窗只读展示。
- `GET /api/forge-devops-workbench/rmp/my-docs?scope=mine|assigned|all&search=<kw>&currentPage=1&numPerPage=10`：对接 `POST /rdp/vpgatway/vrmprovider/vrm/doc/listPage` 返回「我的需求文档」分页列表（前端仅展示业务需求文档并对齐计数），并联调用 `rms/api/listReqDoc` 归一输出提出状态（`OA未提出`/`OA已提出`）与发版状态（`已发版`/`草稿`，不展示内部「已入库」态）；辅助接口失败时静默降级不阻塞主列表。
- `GET /api/forge-devops-workbench/rmp/oa/proposable` & `POST /api/forge-devops-workbench/rmp/oa/propose`：只读查询当前用户可提交 OA 的未提出已发版文档清单，以及承接会话内「OA 需求提出审批单」交互卡片（`conversation.chat.turnTail`）在用户核对/修改表单后亲手点击「发送 OA 审批」触发的两步受控提交（支持第 2 步失败复用 `busReqId` 重试）；模型工具 `forge_workbench_oa_req_propose` 支持只读草稿模式 `mode="draft"`（零写接口）渲染该会话表单卡片，点击单卡「OA审批」或勾选「批量OA审批」默认写入当前会话左侧对话框并就近展示自动淡出浮层（用户发送后即时消除）。
- `GET /api/forge-devops-workbench/rmp/upload-meta`：并联调用 `vrm/documentfolder/getFolderTreeData?authTree=true` 与 `vrm/doc/getUploadFileSize(code=file_size)` 返回授权目录树（按 `useAuth === 2` 标注 `selectable`）、动态解析的默认目录 `/业务需求文档` 及业务需求文档上传体积上限。
- `POST /api/forge-devops-workbench/rmp/docs/upload?fileName=<name>&folderId=<id>`：仅该路由按原始二进制流读取（上限 105 MiB，其他路由维持 128 KiB JSON 限额），校验 `.doc/.docx/.wps` 扩展名与目标目录 `useAuth === 2` 后，串行调用 `vrm/upload` 与 `vrm/doc/saveDoc` 上传业务需求说明书（`idoc_type="1"`）并返回 `docId` 与安全详情外链。
- `POST /api/forge-devops-workbench/deliverables/:deliveryId/upload-rdp`：复用受控交付物白名单校验读取已生成 Word（`.docx`），按用户所选目录（默认 `/业务需求文档`）调用同一上传链路并自动注入 `ai_doc_flag: "1"`（不传 `aidoctplDocId`）。
- `GET /api/forge-devops-workbench/rmp/docs/:docId/versions` & `POST /api/forge-devops-workbench/rmp/docs/:docId/publish`：保留版本查询与发版同源接口能力（供保存至需求平台链路及后端兼容使用；「我的需求文档」卡片已精简移除手动「发版」按钮）。
- `GET/POST /api/forge-devops-workbench/docgen/sessions`、`GET /docgen/sessions/:id?sinceSeq=<n>`、`PUT /docgen/sessions/:id/sections/:scope/:sectionId`、`POST /docgen/sessions/:id/step-transition`、`POST /docgen/sessions/:id/revisions/:scope/:sectionId/{apply,dismiss}`、`POST /docgen/sessions/:id/land-rdp` 及 `POST/GET /docgen/sessions/:id/assets[/:assetId]`：支撑「智能生成业需文档」4 步渐进明晰工作区（定义主题 → 大象多轮澄清与需求分析 → 富文本分级大纲与金鱼审大纲 → 逐章初稿、金鱼终审与一键「保存至需求平台」居中进度弹窗）、严格前后端步骤门禁、800ms `sinceSeq` 差量实时同步、小步快跑分批大纲同步（`append_outline_nodes` 单批 ≤6 节且按层级编号自动归位）、EGM 单文件快照预导出（`export_snapshot`，50ms 落盘受控临时 Markdown 消除大模型拆写耗时）与大象/金鱼 `?` 问号说明、修订章节平滑居中跟焦（`lastUpdatedChapterId`）、切页签卸载重挂载视图记忆、`contentEditable` 无 `dangerouslySetInnerHTML` 防光标回跳与中文 IME 组合兼容、基于有序 `blocks` 的光标位置插图/插表/空行删除与 `Ctrl+B` 加粗，以及 Host 托管临时图床（PNG/JPEG/WebP 魔数校验、单图上限 5 MiB、随会话/插件卸载清理并在生成 Word 时由 `ooxml.mjs` 按 `blocks` 精确混排顺序原生嵌入 `word/media/` 与加粗 run）。
- `GET /api/forge-devops-workbench/rmp/docs?quickSearch=<kw>&latestOnly=true|false&reqCode=<code>&currentPage=1&numPerPage=10` 与 `GET /api/forge-devops-workbench/rmp/outline?docId=<id>`：经 `src/shared/rmp-sso.mjs` 完成 `/sso` 换票后检索 RDP 文档列表及单篇大纲树（路径保留 `/rmp/*` 兼容，用户界面统一展示为 RDP）。
- `GET /api/forge-devops-workbench/templates`：返回固定双语义业务需求模板清单与适用阶段提示（默认选中需求分析阶段业务需求说明书 V1.6）。
- `GET /api/forge-devops-workbench/deliverables/:deliveryId/download`：受控交付物下载兜底路由，二次复核白名单路径与合法 ZIP 后流式输出 `.docx`（强制依赖 `x-forge-workbench-request: 1` 自定义请求头，禁止直接作为 `<a href>` 外链）。
- `POST /api/forge-devops-workbench/prompt/build`：依据动作键（`req.clarify.start`、`req.create.one_sentence`、`req.clarify.from_doc`、`req.card.clarify_and_split`、`story.card.design_and_prep`、`req.oa.propose`）拉取 `/asd/api/requirement/one/<id>`、`/asd/api/story/one/<id>`、`/rdp/.../getTabContent` 或接收弹窗业务诉求、平台资料坐标、OA审批待提交文档坐标与本地附件清单，渲染标准提示词与截断提示。
- `PUT /api/forge-devops-workbench/preferences`：持久化当前用户角色预设及看板/页签排序与显隐开关。

```ts title="导出与宿主接入接口（示意）"
export interface WorkbenchPluginConfig {
  enabled?: boolean;
  apiBaseUrl?: string;
  authMode?: 'iam';
  requestTimeoutMs?: number;
}

export interface WorkbenchTabRegistration {
  kind: 'forge-devops-workbench';
  title: string;
}
```

### 5.2 二期领域页签扩展与多人协作约定

> 注：需求域多轮澄清、知识库 RAG 语义检索、DOP 附件与模板母版拉取及对话流 Word 交付卡片的专项详细设计见 [需求多轮澄清与文档交付详细设计](forge-devops-workbench-req-clarify.md)（`CORP-DSH-DESIGN-028A`）；**完整的 10 步扩域实操 SOP、共享区所有权划分及 PR 评审高频避坑清单见 [DOP 工作台多人并行开发规约与代码审查避坑指南](forge-devops-workbench-dev-guide.md)（`CORP-DSH-DESIGN-028B`）**。

面向后续并行推进「项目」「研发」「测试」「交付（CICD）」「洞察」五大二期领域页签的开发工作，所有扩展工作统一遵守以下模块化边界、命名规范与准入顺序（详细操作细则与 Checklist 以 `CORP-DSH-DESIGN-028B` 为准）：

1. **分域模块化边界（降低多人并行冲突）**：
   - **Host 后端**：直接参照一期 `src/domains/requirement/` 样板，新增领域独立建在包内 `src/domains/<domain>/`（分别为 `project/`、`dev/`、`test/`、`delivery/`、`insight/`，按需包含 `api.mjs`、`links.mjs`、`prompts.mjs`、`service.mjs`、`routes.mjs`、`tools.mjs`），仅通过工厂参数接收 `runtime`（`dopClient`、`rmpClient`、`portalLinks` 等）与 `cliBridge` 端口，严禁跨域横向 `import`（由 `test/service-structure.test.mjs` 守卫拦截）。公共装配点 `src/service.mjs`、`src/http.mjs`、`src/tools.mjs`、`src/portal-links.mjs`、`src/prompt-builder.mjs` 只做薄注册、参数路由与错误信封分发。
   - **Browser 前端**：维持单文件 `client.js` 零相对 ESM 导入形态（遵循 `CORP-DSH-ENG-003` P1），公共弹窗归位 `// §5.5`，在 `// §6.1`–`// §6.6` 按领域划分独占子区间（`§6.1 Requirement`、`§6.2 Project`、`§6.3 Dev`、`§6.4 Testing`、`§6.5 Delivery (CICD)`、`§6.6 Insight`），并在 `// §6.7` `DOMAIN_VIEW_RENDERERS` 注册表登记视图及同步更新 `test/client-structure.test.mjs` 守卫。

2. **统一命名与安全接入规范**：

| 扩展维度 | 统一命名 / 出口约定 | 安全与门禁硬约束 |
|---|---|---|
| 同源 HTTP 路由 | 在 `domains/<domain>/routes.mjs` 定义 `/api/forge-devops-workbench/<domain>/<resource>`（如 `/project/*`、`/dev/*`、`/test/*`、`/delivery/*`、`/insight/*`）并接入 `src/http.mjs` | 自动复用宿主 `connection` 同源鉴权与 `x-forge-workbench-request: 1` 头校验，统一 `no-store` 且零 CORS |
| 上游鉴权与取数 | 在 `domains/<domain>/api.mjs` 复用 `src/shared/dop-client.mjs`（DOP 裸头）与 `src/shared/rmp-sso.mjs`（RMP `_tk`） | 通过 `shared/session-runtime.mjs` 无参 `await ctx.iam.getAccessToken()` 取票；严禁新增静态凭据字段或向浏览器下发令牌 |
| 宿主模型工具 | 在 `domains/<domain>/tools.mjs` 定义 `forge_workbench_<domain>_<action>`，于 `src/tools.mjs` 统一登记 | 默认仅开放只读工具；已受控引入的 OA审批写工具（`forge_workbench_oa_req_propose`）强制校验显式 `confirmed: true` 人工确认门禁，后续新增写操作须同步单列契约与确认门禁 |
| 提示词动作键 | 在 `domains/<domain>/prompts.mjs` 定义 `<domain>.<entity>.<action>`，注册入 `src/prompt-builder.mjs` 与 `src/service.mjs` 分派表 | 强制长度裁剪上限与二次确认弹窗，仅写入对话草稿箱或剪贴板，严禁自动触发发送 |
| 外部跳转链接 | 在 `domains/<domain>/links.mjs` 定义并汇总至 `src/portal-links.mjs`（基于 `shared/url-safety.mjs`） | 统一基于 `apiBaseUrl` 构造安全 `http:`/`https:` 链接；严禁在前端硬拼 URL 或携带令牌参数 |
| 既有能力复用 | 经 `src/shared/cli-bridge.mjs` 复用 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee` 公开边界 | 代码仓/PR/Issue/变更查询优先复用已有包导出，严禁跨包使用相对路径深导入源码 |

3. **新领域页签四步开发准入清单**：
   1. **契约先行**：核验内网真实接口结构与字段约束，先同步更新 [工作台契约](../../contracts/devops-workbench-contract.md)（标注未实际联调项）。
   2. **挡板与脱敏夹具**：在仓库 `scripts/probe/fixtures/dop-workbench/`（支持按 `<domain>/*.json` 子目录存放）补齐二次脱敏样本（严禁含真实域名、IP、工号、姓名及组织名），并在 [mock-dop-server.mjs](../../../scripts/probe/mock-dop-server.mjs) 对应 `// --- Domain:` 分区扩展仿真路由与 [挡板测试](../../../tests/probe-mock-dop-server.test.mjs)。
   3. **分域实现与隔离守卫**：完成 `src/domains/<domain>/` 与前端 `// §6.x` 视图 + `DOMAIN_VIEW_RENDERERS` 注册；严守插件包零内置 Mock、零测试夹具、零域间直接 `import` 与零分队硬编码红线。
   4. **测试与门禁收口**：独立新增 `test/domain-<domain>.test.mjs` 补齐正反向单元测试，通过全量单测（含 `service-structure.test.mjs` 与 `client-structure.test.mjs` 守卫）、`node scripts/check-docs.mjs`、`auditTarball` 及敏感扫描校验，如实区分外网挡板验证与内网实机未验项。

## 6. 权限、凭据与数据

严格遵守 [SQLite 存储扩展规范](../../engineering/sqlite-storage-conventions.md) 中的职责划分，凭据、换票会话与个人工作台配置物理隔离：

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 凭据与 RMP `_tk` 会话 | DOP 令牌唯一由 `@heluo/forge-core-iam`（`ctx.iam`）托管；RMP `_tk` 由 `src/shared/rmp-sso.mjs` 仅在 Host 内存按当前用户标识缓存（上限 11.5h，切换账号/登出即清空），绝不落盘或下发给 `client.js` | 随 IAM 会话刷新、登出清理或 `_tk` 过期自动重换 | 返回 `UNAUTHORIZED` / `UPSTREAM_AUTH_DENIED` / `RMP_SSO_EXCHANGE_FAILED` 引导重登，不伪造数据 |
| `myProfile` 与业务上下文 | 4.77 MB 全量 `myProfile` 仅在 Host 端内存解析并按白名单字段裁剪投影（保留轻量化 `teams` 最多 100 项，彻底剔除 `roles`/`permissions`），原始全量体随解析立即释放 | 请求级与短内存会话缓存（账号切换失效） | 解析异常触发明确降级错误，不向前端传递未裁剪大对象 |
| 企业文档品牌档案 | `src/shared/brand-profile.mjs` 消费 `/aic/api/workbench/doc-brand-profile`，校验 PNG SHA-256，向浏览器仅暴露文本摘要 `brand`（不含 Base64/二进制字节） | 按端点缓存 10 分钟（配置切换/销毁清空） | 失败或校验失败静默降级为中性默认值，不阻塞工作台或文档渲染 |
| 用户定制偏好数据 | 通过 `src/shared/preferences.mjs` 写入独立配置表，存储 `rolePreset`、看板/页签排序与显隐开关及所选分队 `activeTeamId` | 用户主动调整覆盖；卸载可清理或保留配置 | 读失败回退默认布局；写失败保留当前状态并显式提示 |
| 运行与安全日志 | 只记录 `requestId`、逻辑路由名、HTTP 状态码与耗时；严禁打印 `Authorization` 头、`_tk`、Cookie、RMP 文档正文与宿主机路径 | 沿用宿主审计与日志轮转策略 | 日志失败按策略告警但不泄露敏感字段 |

## 7. 流程

### 7.1 页签唤起、双轨取数与提示词生成主流程

```mermaid
flowchart TD
  A["点击左侧 sidebar.panellist 入口（缺 layout 时回退 sidebar.footer.action）"] --> B{"检测 sidebarRight / sidebarRightTabs 是否可用"}
  B -->|"是（多页签容器就绪）"| C["openTab('forge-devops-workbench') Claim->Focus->Seat->Expand"]
  B -->|"否（基线宿主降级）"| D["打开 shell.overlay 抽屉并标注降级提示"]
  C --> E["请求 GET /bootstrap 与 GET /summary"]
  D --> E
  E --> F{"检验 apiBaseUrl 与 IAM 登录态就绪"}
  F -->|"未配置或未登录"| G["Fail-Closed 渲染显式配置/重登引导"]
  F -->|"就绪"| H["Host 并发：DOP 裸头（6 待办+5 看板）+ RDP /sso 换 _tk 后 Bearer（RDP 待办）"]
  H -->|"DOP 403 / RDP 401"| I["分别触发 IAM 刷新重试 1 次 / _tk 重换 1 次"]
  H -->|"局部超时或成功"| J["白名单投影并渲染待办/看板（partialErrors 局部提示）"]
  J --> K1["入口 A：点击「需求澄清与编写」选模板/资料/本地文件"]
  J --> K2["入口 B：点击「我的需求 / 我的用户故事」卡片动作"]
  K1 --> L1["POST /prompt/build（req.clarify.start）"]
  K2 --> L2["POST /prompt/build + 二次确认弹窗"]
  L1 -->|"一步直达新会话或当前会话草稿箱"| N["createDrafts/requestDraftInitialization + 原生附件（不自动 send）"]
  L2 -->|"用户确认或未挂 conversation.input"| N
  N --> P["对话收敛调 forge_workbench_doc_render 产出 .docx 并在 turnTail 渲染交付卡片"]
```

### 7.2 并发、超时、取消与退出约定

1. **串行刷新与请求合并（P7）**：当用户切换需求/实施/项目看板视角参数或点击刷新时，客户端与 Host `src/domains/overview/service.mjs` 按“最新请求优先（Last-Request-Wins）+ 同键飞行请求复用（In-Flight Coalescing）”处理，取消过期请求避免旧视角覆盖新视角。所有页签切换、视角筛选、搜索查询与子项懒加载期间均通过顶栏不定进度条（`wb-top-loading-bar`）、刷新图标旋转及局部 `LoadingBar`（`role="status" aria-live="polite"`）配合旧内容 `.heluo-wb-dimmed` 柔暗过渡向用户明确反馈加载进度与完成时机，杜绝静默等待或空态误闪。
2. **7 路并发与分路独立超时**：待办 7 路请求与三大进展板 5 路请求各自绑定独立 `AbortController`；例如 RMP 未换票成功或 ITSM 超时时，其余 DOP 看板与待办照常渲染并在 `partialErrors` 显式标明失效源。
3. **取消与二次确认**：用户关闭确认弹窗或点击“取消”时，绝不修改当前会话草稿箱已有文本；草稿箱非空时提供“追加插入（`insertText`）”或“替换草稿（`setDraft`）”选项。
4. **插件停用与退出**：Host Cordis `dispose` 阶段中断所有在途 HTTP 请求、清除内存中 RMP `_tk` 缓存与 `myProfile` 投影缓存、注销路由；浏览器侧卸载页签槽位与左侧入口。
5. **新会话来源页面承接与待发送提示规范**：凡通过 `writeDraftInNewSession` 从工作台任意业务入口（如「智能生成业需文档」、OA 审批等）开启新对话会话时，客户端统一在模块级 `sessionHandoffMap` 登记目标 `sessionId` 的来源上下文（含来源域/子页签/工作区开关、`collapseProgress: true` 与 `awaitingSendTip` 文案，TTL 120 秒）。新会话挂载右侧工作台时按 `sessionId` 消费该记录：自动定位并展开来源页面、默认收起顶部三大进展看板以释放内容空间，并在顶部展示醒目的左向引导提示条提醒用户核对左侧草稿箱提示词后点击发送；会话状态机在用户发送并收到大模型首次进展回写前保持 `awaiting_send` 态，绝不提前启动耗时计时器或误判已开始生成。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 未配置 `apiBaseUrl` 或格式非法 | 启动/请求阶段 Fail-Closed 拒绝挂载真实聚数 | 界面提示缺少 DOP 服务地址配置及配置路径 | 修复配置后可重试 |
| 基线 DSH 未提供 `sidebarRight` 多页签 API | 回落至 `shell.overlay` 抽屉展示 | 顶部提示“当前宿主不支持右侧多页签并存，已切换抽屉视图” | 否（依赖宿主升级） |
| 基线 DSH 未暴露 `conversation.input` 槽位 | 跳过草稿写入，切换为复制路径 | 二次确认按钮显示“复制提示词”并提示已复制到剪贴板 | 否 |
| DOP API 返回 HTTP `403 Access Denied` | IAM 模式刷新 Token 后至多重试 1 次；仍 `403` 归为 `UPSTREAM_AUTH_DENIED` | 渲染登录/授权失效引导卡，不将 `Access Denied` 纯文本当 JSON 抛解析异常 | 重登后可手动刷新 |
| RMP API 返回 HTTP `401` 空响应体 | 丢弃本地 `_tk` 缓存并重走 `/sso` 至多 1 次；`/sso` 亦失败报 `RMP_SSO_EXCHANGE_FAILED` | RMP 待办或文档检索栏局部降级提示重登，不影响 DOP 看板可用性 | 重登后可手动刷新 |
| 上游返回 HTML 网关拦截页或 JSON 字段漂移 | `Content-Type` 与 Schema 守卫拦截 `UPSTREAM_SCHEMA_DRIFT` | 对应模块展示“返回格式异常或企业网关未鉴权” | 修复后重试 |
| `getOutlineTree` / `selectArtInfo` 错误传参预防 | `src/shared/rmp-sso.mjs` 强制编码 `application/x-www-form-urlencoded`；外网挡板对错误 JSON 请求回 `400` 防回归 | 开发/测试阶段立刻暴露传参协议错误 | 否 |
| 外部请求缺失 `x-forge-workbench-request: 1` 头 | `src/http.mjs` 直接拒绝返回 HTTP `403` | 调用端收到明确同源校验拒绝响应 | 否 |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `workbench.bootstrap.loaded` | `authMode`, `isLoopbackEndpoint`, `capabilities`（`sidebarRight`/`conversation` 布尔标志）, `durationMs` | Host 诊断日志 | 随宿主日志周期（零 Token 字段） |
| `workbench.api.partial_error` | `domain`（`dop` \| `rmp`）, `routeKey`, `httpStatus`, `errorCode`, `requestId` | Host 诊断日志 | 随宿主日志周期 |
| `workbench.rmp.sso_exchange` | `outcome`（`hit` \| `refreshed` \| `failed`）, `httpStatus` | Host 安全日志 | 严禁输出 `_tk` 或 `<SSO token>` |
| `workbench.prompt.generated` | `promptKind`, `docCount`, `charLength`, `truncated`, `deliveryTarget`（`draft`/`clipboard`） | Host 审计 / 本地遥测指标（遵循 [观察事件契约](../../contracts/metrics-events.md)） | 不保存提示词全文内容 |

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 静态规范与结构守卫 | `client.js` 单文件零相对导入、`// §1`–`// §8` 含 `§5.5` 与 `§6.1`–`§6.8` 锚点、宿主 `--dsw-*` 设计 Token 门禁、`service.mjs` 无状态薄装配、shared/domains 单向零耦合及变异破坏必败断言；零内置 Mock 与 `mock` 字样禁项扫描；详情页元数据与文档规则一致 | `node --run check:static`、包内 `test/client-structure.test.mjs`、`test/design-tokens.test.mjs`、`test/service-structure.test.mjs` 及跨仓 `tests/plugin-display-metadata.test.mjs` |
| 单元与状态机 | 7 路并发局部超时降级、视角切换并发去抖、`myProfile` 4.77 MB 裁剪投影、6 域偏好校验与 `efficiency -> insight` 平滑迁移、`rmp-sso` 信号解耦与代次防脏回写、多轮需求澄清取证、OOXML 渲染与 5 类提示词截断 | `node --test "packages/forge-plugin-devops-workbench/test/*.test.mjs"` |
| 外网独立挡板协议测试 | 真实子进程启动 `scripts/probe/mock-dop-server.mjs`，验证全套夹具二次脱敏底线、DOP 裸头/错加 `Bearer` 返回 403、RDP 直透返回 401 空体、`/sso` 换 `_tk` 闭环、`getOutlineTree` form 强校验、`doc-brand-profile` 与 401/403/429/503 故障注入 | `node --test tests/probe-mock-dop-server.test.mjs` |
| 宿主接线与多页签探针 | 模拟/真实宿主环境验证 `sidebar.panellist` 点击唤起/聚焦 `sidebarRight.openTab`、新会话自动保持右栏工作台及无 `sidebarRight` 时的 `shell.overlay` 降级 | 包内宿主接缝集成测试与 DSH 实机探针 |
| 端到端离线联合联调 | 同时拉起 `mock-iam-gateway.mjs` + `mock-dop-server.mjs`，完整走通登录 → 打开右页签 → 7 路待办与三板切换 → 需求多轮澄清与 Word 交付卡片闭环（未调用 `send()`） | 端到端离线脚本与桌面走查（内网真网关单列验收） |

> 离线与隔离实测边界：包内 8 组测试套件（含结构/设计 Token 守卫及变异断言）与跨仓 `tests/probe-mock-dop-server.test.mjs`、`tests/plugin-display-metadata.test.mjs` 已纳入日常回归验证；同时已在隔离临时 `DSH_HOME` 完成基于进程外独立挡板的 Web/桌面走查及 OpenCode Go 多轮澄清自动化评测（控制台零致命错、绝不自动调用 `send()`）。**以上结论均基于外网挡板与隔离宿主获得，不代表目标内网企业统一网关与全平台实机验收已通过。**

## 11. 打包、升级与回退

1. **包与入口约定**：包名 `@heluo/forge-plugin-devops-workbench`，目录 `packages/forge-plugin-devops-workbench/`，声明 `"private": true` 与 `"engines": { "dsh": "..." }`；`peerDependencies` 仅可按宿主规范将 `react` 声明为可选对等依赖，禁止将 `@deepseek-ai/dsh` 打入依赖闭包或运行 `install` 生命周期脚本。
2. **产物严格隔离**：发布 tarball 仅包含 `package.json`、`README.md`、`client.js`、`src/**/*.mjs`（含 `src/shared/*` 与 `src/domains/*`）、`locale/*.json` 与可选补丁层/说明文档；`scripts/probe/` 下的独立挡板与脱敏夹具、`test/` 与 `node_modules/@deepseek-ai/` 均被 `auditTarball` 物理阻断进入发布包。
3. **升级与内网配置**：公版发布产物零企业地址且零内置 Mock；支持「本机连接配置覆写 > 企业私版预置包配置 > 环境变量 `FORGE_DEVOPS_DOP_ENDPOINT` / `FORGE_DEVOPS_TIMEOUT_MS` > 安装期判定的网络区域入口」四层内网快速切换（兼容 `ekb` / `HELUO_EKB_*` 双轨配置），企业内网打包或切换环境变量即可直接联调上线，无切换分支风险。
4. **回退策略**：无需改动 DSH 核心，卸载包或置 `enabled: false` 即时摘除入口，不影响 `@heluo/forge-plugin-devops`、`@heluo/forge-plugin-gitee` 与 `@heluo/forge-core-iam`；卸载前自动丢弃内存中 `_tk` 缓存。
5. **未验证清单**：基线宿主（见 [.dsh-version](../../../.dsh-version)）右栏多页签 API 实机可用性、RMP `/sso` 参数 `<SSO token>` 与 IAM 令牌同源性、三大进展板精确列表筛选外链在目标企业实例中的实机跳页行为、Windows/麒麟/UOS 实机布局。
6. **随员工包交付**：本包登记为桌面扩展 `devops-workbench`（[登记表](../../../services/forge-desktop/enterprise-config.mjs)，[#993](https://github.com/hrygo/heluo-forge/issues/993)）。仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-devops-workbench`（插件在 `packages/` 下的目录名）时，员工包作业就用统一的出包器把它构建一次，四个桌面安装包照包原样暂存，安装器写入；不列出就不随包。它不限网络，没有自己的发布配置键：随包安装的终端没有做前三层配置时，地址按第 3 条取安装期判定的区域入口。单独安装的方式不变。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 | 门禁 |
|---|---|---|---|
| 仓库基线 DSH 版本（见 [.dsh-version](../../../.dsh-version)）是否已包含 `0.2.2-rc.3` 同等 `sidebarRightTabs` / `sidebarRight.openTab` 与 `conversation.input` 接口，或是否需走 `shell.overlay` 降级通道 | DSH 宿主团队 / 本机基线实测 | 决定右侧多页签原生直连还是启用一级兼容降级视图 | G1 / G2 |
| RMP `/rdp/vpgatway/vrmprovider/rms/api/sso` 所需的 `<SSO token>` 是否直接复用当前 IAM / DOP 同一令牌 | DOP / RMP 提供方 / 内网探针实测 | 决定 `src/shared/rmp-sso.mjs` 换票入参是直接取 `ctx.iam.getAccessToken()` 还是经前序 SSO 接口获取 | G1 |
| 「项目」「研发」「测试」「交付（CICD）」「洞察」五个领域页签的具体卡片交互、HTTP API 与提示词场景范围 | 业务需求方与各域开发负责人 | 决定二期扩展接口列表与页签组件范围，不影响一期上线 | 需求澄清 |
| 未来二期若开放从工作台直接触发需求新建或状态流转（受控写），其 C3 确认粒度、幂等台账与回查策略如何接入 `@heluo/forge-core-policy` | 安全与策略团队 / 平台负责人 | 仅影响二期受控写放开准入 | G2 |

## 实现与验证记录

**实现边界**：`@heluo/forge-plugin-devops-workbench`（「DOP 工作台」）已完成当前阶段架构收口、6 域规范对齐与需求多轮澄清及文档交付能力建设（`src/shared/` 基础设施 + `brand-profile.mjs` 企业品牌与 `uiLabels` 动态配置 + `src/domains/{overview,requirement}/` 分域隔离 + `doc-inspector.mjs` 只读文档解析与内嵌图抽取 + `doc-renderer.mjs` 分段草稿累加与确定性渲染 + 随包 `skills/req-clarify/` 与 2 份业务需求 `.template.json` / 22-part 脱敏 `.ooxml-shell.json` 模板壳 + `client.js` 单文件 `// §5.5` 与 `// §6.1`–`// §6.8` 6 域与交付卡片注册表），提供顶部 7 路待办、轻量化分队下拉框（`wb-team-select`）与三大进展板（仅有效链接启用 `.heluo-wb-clickable:hover`，无跳转指标静态展示；需求 5 阶段与项目进展 3×3 S 型流节点均使用不透明底色防导轨透视且深色主题主按钮悬停锁定高对比色）、通过 `EXPOSED_DOMAINS` 开放展示「需求、研发、交付、洞察」4 个领域页签并支持定制弹窗显隐排序（`IMPLEMENTED_DOMAINS` 保持 `['requirement']`，研发/交付/洞察渲染二期只读占位卡且项目/测试继续隐藏；`preferences.mjs` 维护 `requirement`/`project`/`dev`/`test`/`delivery`/`insight` 6 域 schema、通过 `LEGACY_DOMAIN_ALIASES` 将历史 `efficiency` 平滑迁移至 `insight` 并自动升级内置预设历史偏好）、「需求」页签（单入口「需求澄清与编写」极简弹窗、我的需求/故事、RDP 文档检索与大纲正文读取、5 类提示词确认写入草稿箱与 `turnTail` Word 交付卡片）、12 个 `forge_workbench_*` 工具（10 只读 + 1 确定性渲染 + 1 交付校验登记，支持 EKB/代理双轨检索、环境变量注入与 `.docx`/`.pdf` 内嵌图识别联动）、四层内网切换配置热更新（正常态静默继承，仅缺失/异常时按需引导）与纯 IAM 无参取票认证；插件本体零内置 Mock、零测试夹具，且对外 UI 文案统一采用 `DOP`/`RDP`（支持品牌接口 `uiLabels` 覆盖）。二期多域扩展规约见 [forge-devops-workbench-dev-guide.md](forge-devops-workbench-dev-guide.md)（`CORP-DSH-DESIGN-028B`）。

**本地离线与隔离闭环测试**：包内单元测试与结构守卫（含 `test/service-structure.test.mjs` 与 `test/client-structure.test.mjs` 变异破坏验证、TopBar 分队选择、悬停收敛、动态 `brandStore`、工作台 5 秒自消 `notice` 门禁、OOXML 动态目录重建、三类原生图示渲染、`doc-renderer` 分段草稿累加与并发互斥状态机以及 `doc-inspector` `.docx`/`.pdf` 分章节解析与内嵌图隔离抽取和安全拒收边界）及进程外独立挡板测试 `tests/probe-mock-dop-server.test.mjs` 均已纳入本地回归；同时已通过 `scripts/probe/run-req-clarify-eval.mjs` 完成 5 场景离线评分校验与基于 OpenCode Go `deepseek-v4.1-flash` 的实机多轮澄清评测（配合隔离临时 `DSH_HOME` Web 宿主全链路闭环证据）。

**随员工包交付**（#993）：真实的包经 `scripts/build-enterprise-bundle.mjs` 的 `buildBundle` 按包名出包，56 个条目，含随包技能、模板资源、补丁层与中英文说明，对底座版本的钉定与出包时给的底座一致，`verifyBundle` 通过；出包、四个桌面目标的暂存与草稿上传的清理各有用例核对，共 498 项，497 项通过、1 项只在 Linux 上运行而跳过。真实 tag 构建与目标机安装未实测。

**未验证项**：[.dsh-version](../../../.dsh-version) 目标基线版本实机联调、内网企业 DOP/RDP/知识库/AIC 品牌接口真实服务联调与 `/sso` `<SSO token>` 同源性、Windows/银河麒麟/UOS 双端生产打包与布局实测均未执行，不以离线挡板或本机隔离环境代替内网生产验收。
