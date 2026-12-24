# Coremail 单仓原生迁移与融合体验实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-050 |
| 文档名称 | Coremail 单仓原生迁移与融合体验实施方案 |
| 版本 | V0.4.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | 小原 Work（`heluo-forge`）单仓原生迁移 Coremail 邮件工作台，涵盖 `@heluo/forge-plugin-mail` 插件、无壳 HTML 画布融合、`services/forge-desktop` 桌面壳联动及老用户一次性迁移 Skill |
| 最后更新 | 2026-12-24 |
| 门禁 | 按 Stage 1–4 阶段验收标准与 CORP-DSH-ENG-003 P1–P12 守卫逐项验收；未达开箱即用与 UI 零困扰红线前严禁正式版默认启用 |

> 编制依据：2026-12-24 核验 `heluo-forge` 主干（`services/forge-desktop`、`packages/forge-plugin-devops-workbench`、`packages/forge-plugin-skills-manager`、`packages/forge-plugin-experts`、`packages/forge-core-iam`、`packages/forge-core-credentials-keychain`、`deploy/build.json`、`scripts/build-enterprise-bundle.mjs`、`scripts/check-bundle-tarballs.mjs`）及既有 Coremail 独立邮件客户端（`Zy-Mail` `v2.0.11`）源码，结合[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（CORP-DSH-ARCH-011）与[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003），经三轮 EGM 深度审查修订（V0.4.0）制定本实施方案。本文档为实施计划草案，尚未进入代码实施与企业真机联调。
>
> 关联文档：[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)、[设计索引](../design/README.md)、[项目协作规范](../../AGENTS.md)。

## 1. 结论与迁移决策

为彻底消除小原 Work 集成外部 Coremail 客户端导致的双排菜单、双顶栏、双桌面壳割裂及跨仓版本锁步成本，采用 **「`heluo-forge` 单仓维护 + 全新 IAM 隔离数据模型 + Fastify 路由桥接无损复用 + DSH 原生薄插件 + 无壳 HTML 邮件画布 + 一次性老用户迁移 Skill」** 方案：

1. **单仓一体化与零历史包袱**：在 `heluo-forge` 新增独立扩展包 `packages/forge-plugin-mail/`（`@heluo/forge-plugin-mail`），采用基于 `DSH_HOME` 的全新 IAM 隔离存储目录与统一数据模型，不背负旧版独立客户端的路径、Schema 与进程兼容包袱；少量老用户通过独立可卸载的 `mail-migrate` Agent Skill 按需迁移高价值数据。验收完成后归档原独立仓库。
2. **最高 ROI 后端复用法（路由层零重写）**：从 `Zy-Mail/src/adapters/sidecar/server.js` 与 `src/webui/routes/` 抽取无端口监听的 Fastify 领域路由注册层，在 `src/http.mjs` 中通过 DSH `webServer.register` 直接桥接 `/api/forge-mail/*` 并前置挂接 `ctx.iam` 准入中间件，完整保留 SSE 实时推送、附件流式传输及既有领域路由，避免高成本手写重写与功能回归。
3. **清晰职责切分（原生薄壳 + 无壳同源画布）**：
   - **原生薄插件（单文件 `client.js`）**：按 DSH 真实槽位注册 `sidebar.panellist`（左侧主导航入口 + Host 驱动实时角标）、`main`（邮件工作区占位与激活信号）、`shell.overlay`（常驻保活的同源 `iframe` 渲染层，仅在 `main` 激活态显示并贴合主内容区几何坐标）、`tool.call.toolview` / `conversation.chat.turnTail`（对话流摘要/待办/草稿审批卡片）、`conversation.input.right` / `conversation.composer.dock`（轻量引用入口）及 `settings.section`（`设置 → 邮箱`）。
   - **无壳 HTML/React 画布**：由 Host 同源托管在 `/forge-mail/app/`，移除独立 `Header`/`Sidebar`，顶部合并为对齐 `window-chrome.mjs`（`OVERLAY_HEIGHT = 40`）且带平台窗控安全区的 40px 融合导航条；全部前端请求与 `local-session.ts` 统一经 `apiBase` 适配层映射至 `<basePath>/api/forge-mail/*`（兼容反向代理前缀），`hostSurface.ts` 与 `nativeNotifications.ts` 切换至 `"dsh"` 桥接并清除 `__TAURI__` 耦合；外部邮件正文在画布内继续通过受限 `sandbox` iframe 与严格 CSP 实现二次安全隔离。
4. **显式出包构建（不拖慢全仓 `check:static`）**：`webui/` 构建产物 `assets/app/` 列入 `.gitignore` 且**不挂载至 `prepack`**，避免触发全仓 `scripts/check-bundle-tarballs.mjs` 的 `npm pack --dry-run` 拖慢无关 PR；仅在 `scripts/build-enterprise-bundle.mjs` 与发布工作流中显式执行 `build-webui.mjs` 生成确定性产物并完成自包含 tarball 闭包核验。

## 2. 迁移范围、功能无损清单与裁撤决策

坚持「高价值核心资产无损迁入，历史包袱与重型边缘依赖果断裁撤」原则：

| 原 Coremail 模块 / 能力 | 迁移处置 | 目标归属与说明 |
|---|---|---|
| 核心领域引擎与数据平面（`node:sqlite` WAL/FTS5、Coremail HTTP 协议、`CoremailGateway`、增量同步、草稿审批状态机与 `approval-container.js`、受保护收件人策略、四段回读核验、附件文本解析 `postal-mime` / `mammoth` / `read-excel-file` / `pinyin-pro`） | **迁入并解耦旧配置源** | `packages/forge-plugin-mail/src/core/`，基于全新 IAM 隔离 Schema 运行，将 `product-profile.js` 替换为 `forgeEnterpriseBase.mail`（P11）注入配置；第三方运行时依赖随 `build-enterprise-bundle.mjs` 完成自包含 tarball 闭包打包 |
| 既有效率与后台能力（静默巡检、会话保活、晨间简报、`situations/contexts`、19k+ 本地联系人补全、撤回审批、邮件模板、优先级规则、SSE 实时流） | **无损迁入** | 从 `src/adapters/sidecar/server.js` 与 `src/webui/routes/` 抽取无端口监听的 Fastify 路由层经 `webServer.register` 桥接复用，后台巡检/保活/简报由 `service.mjs` 按需与空闲调度托管 |
| 邮件 WebUI（React + TypeScript + Vite） | **迁入、去壳并去 `__TAURI__`** | `packages/forge-plugin-mail/webui/`，复用并扩展 `embed-mode.ts`（新增 `"dsh"`）与 `agent-handoff.ts`；新增统一 `apiBase` 替换 `App.tsx`/`realtime.ts`/`local-session.ts` 硬编码 `/api/*` 并移除 `/api/update/*` 轮询；为 `hostSurface.ts` 与 `nativeNotifications.ts` 接入 `"dsh"` 适配器并移除 `__TAURI__` |
| 邮件 Skill 与老用户迁移 Skill | **精简迁入 + 新增** | `skills/mail/`（编排原生工具 `mail_*`）+ 独立可卸载 `skills/mail-migrate/`（仅服务少量老用户迁移） |
| 诊断与引导（`src/doctor/`、`src/onboard/`） | **轻量化收口** | 收口至 `设置 → 邮箱` 的「连接诊断」与首次打开空态引导 |
| 独立 Tauri 桌面壳、外部桥接插件（`packages/dsh-mail`）与 `desktop-events.js` | **彻底裁撤** | 窗口、托盘、通知、徽标与 Coremail 登录窗收口至 `services/forge-desktop`（Electron） |
| 独立安装/更新/升级/发布引擎、`src/migration-v2/`、sidecar 进程守护、Playwright 兼容层（`playwright-core`）、旧 OS Keyring 适配器 | **彻底裁撤** | 随小原 Work 统一员工包与插件市场分发；登录改走 Electron 独立持久化窗口，凭据全走 `ctx.credentials` |
| 外部记忆同步（`Hindsight`）、独立品牌构建脚本、`obsidian-writer.js`、重型 OCR（`tesseract.js`） | **彻底裁撤** | 避免引入无效外部同步与重型二进制；品牌令牌统一消费 `@heluo/forge-core-brand` |

## 3. 单仓目录结构与全新数据模型

### 3.1 目录结构设计

满足 `CORP-DSH-ENG-003` P1–P12 规范，且避免压缩前端产物入库造成主仓 PR 噪音或拖慢 `check:static`：

```text
heluo-forge/
├── packages/
│   └── forge-plugin-mail/                  # @heluo/forge-plugin-mail
│       ├── package.json                    # engines.dsh >= 0.3.0-rc.2, peer: @heluo/forge-enterprise-bundle
│       ├── cordis.patch.yml                # cordis:group 强依赖 forgeEnterpriseBase@0.1.0
│       ├── client.js                       # 无打包单文件原生薄插件（满足 P1）
│       ├── src/
│       │   ├── index.mjs                   # Cordis 薄装配入口（满足 P2，读取 ctx.fiber.rawConfig 满足 P11）
│       │   ├── service.mjs                 # 业务门面与显式状态机（登录/同步/草稿并发串行，满足 P6）
│       │   ├── http.mjs                    # webServer.register 桥接 Fastify 领域路由 + 托管 /forge-mail/app/*
│       │   ├── tools.mjs                   # 模型工具：mail_search / read / todos / draft_preview
│       │   ├── auth-bridge.mjs             # 强校验 ctx.iam + 同源/CSRF + 桌面回环会话导入 → ctx.credentials
│       │   └── core/                       # 纯领域引擎、IAM 隔离 SQLite 数据平面与抽取后的 Fastify 领域路由
│       ├── webui/                          # React + TS + Vite 无壳融合画布源码（apiBase + dsh 适配器）
│       ├── assets/
│       │   └── app/                        # .gitignore 忽略；仅由 build-enterprise-bundle.mjs 与发布流水线显式生成
│       ├── skills/
│       │   ├── mail/                       # 随包日常邮件 Skill
│       │   └── mail-migrate/               # 独立可卸载的老用户一次性迁移 Skill
│       ├── scripts/
│       │   └── build-webui.mjs             # 确定性构建 webui → assets/app/（供显式出包与插件独立 CI 调用）
│       ├── docs/DETAIL.{zh,}.md            # P10 面向终端用户的简洁中英文详情页
│       ├── locale/{zh,en}.json
│       └── test/                           # 单测 + P1/P2/P5/P6/P8/P12 结构与安全守卫
└── services/
    └── forge-desktop/                      # 仅做通用壳能力增强，不侵入邮件业务逻辑
        ├── enterprise-config.mjs           # 登记 plugin.mail 命名空间与扩展角色
        └── src/                            # 复用 iam-login.mjs 范式的持久化登录窗 + 回环会话回传 + 托盘/通知联动
```

### 3.2 全新 IAM 隔离存储与数据模型

- **存储隔离**：沿用 `HeLuoForge` 的 `DSH_HOME`（默认 `~/.dsh`）目录约定，每个 IAM 主体独占 `${DSH_HOME}/forge-mail/<iamPrincipalHash>/`（含单一 `mail.db` 与 `attachments/`），与旧版 `~/.zymail/` 完全物理隔离，天然消除旧端双写锁冲突与共享设备串号风险。
- **统一 Schema**：邮件、线程、FTS5 索引、草稿审批、行动项、知识条目、联系人、受保护收件人策略、优先级规则与邮件模板统一落入 `mail.db` 单一事务库，废除分散的 `user.toml` 与多文件配置。
- **AI 双向联动字段**：`mail_drafts` 原生增加 `conversation_id`、`turn_id`、`tool_call_id`、`approval_status` 字段，使画布内批准、编辑或驳回草稿时可实时回刷原对话流中的草稿卡片状态。

### 3.3 少量老用户一次性迁移 Skill（`skills/mail-migrate/`）

- 核心代码 `src/core/` 不包含任何旧版路径探测或 Schema 兼容逻辑。
- 老用户在对话中唤起 `mail-migrate` Skill 后，按四步执行：（1）检测旧版独立客户端是否仍在运行并提示退出；（2）只读读取旧版 `~/.zymail/`；（3）仅迁入高价值用户资产（**受保护收件人策略、优先级规则、邮件模板、行动项、知识条目、未发送草稿**）；（4）邮件正文与 FTS5 索引由新端 Coremail 增量同步干净重建。过渡期结束后可直接移除该 Skill。

## 4. UI 融合架构与完整端到端用户旅程

### 4.1 原生插件 UI（薄 `client.js` 与真实 DSH 槽位）

| 真实 DSH 挂载槽位 | 职责边界 |
|---|---|
| `sidebar.panellist` | 左侧主导航仅占 1 个一级图标「邮件」+ 由 Host `service.mjs` 独立驱动的实时未读/待审批角标；点击切入邮件主视图 |
| `main` + `shell.overlay` | `main` 渲染轻量占位容器并上报主内容区边界坐标；同源邮件 `iframe` 常驻挂载于 `shell.overlay`，仅在 `main` 激活时可见并严丝合缝贴合主内容区，彻底避免切回对话时 DSH 卸载 `main` 导致草稿与 SSE 丢失 |
| `tool.call.toolview` / `conversation.chat.turnTail` | 对话内呈现邮件摘要卡、待办卡与草稿待审阅卡；支持接收画布回执实时更新为「已发送 / 已驳回」 |
| `conversation.input.right` / `conversation.composer.dock` | 仅保留极简「引用邮件/线程」选择器与轻量状态提示，彻底移除重型悬浮面板 |
| `settings.section` / `settings.section.icon` | `设置 → 邮箱`：账号状态、一键登录/重登、同步频率、通知/隐私偏好、受保护收件人策略与连接诊断 |

### 4.2 无壳 HTML 画布融合与避坑契约

1. **40px 融合顶栏与平台安全区**（对齐 `window-chrome.mjs` `OVERLAY_HEIGHT = 40`、`MIN_WINDOW_WIDTH = 960`）：
   - 左侧分段 Tab：今日 · 收件箱 ▾（内置自定义文件夹 / 标签 / 归档 / 垃圾箱下拉切换，不增设第二侧栏）· 已发送 · 草稿箱 (M) · 行动项 · 知识；`<1120px` 窄屏自动将次级 Tab 折叠入「更多」菜单；
   - 中间全局搜索框（`⌘K`）与可拖拽空白区（显式 `-webkit-app-region: drag`，所有交互控件声明 `no-drag`）；
   - 右侧「写邮件」主按钮 + 同步状态小胶囊 + 「⚙」直达宿主 `设置 → 邮箱`；Windows 无边框模式下右侧预留 `140px` 安全避让区，杜绝原生最小化/最大化/关闭按钮遮挡顶栏控件。
2. **统一 `apiBase` 前缀适配、去 `local-session` 硬编码与去 `__TAURI__`**：
   - 参照 `packages/forge-plugin-skills-manager/src/api-base.ts`，在 `webui/` 中新增 `apiBase` 工具，基于 `window.location.pathname` 将 `/forge-mail/app/...` 动态推导为 `<basePath>/api/forge-mail`，全量替换 `App.tsx`、`realtime.ts` 及 `local-session.ts` 中硬编码的 `/api/*` 拦截与 `/api/events`，并删除残留的 `/api/update/*` 轮询逻辑。
   - 为 `webui/src/utils/hostSurface.ts` 与 `nativeNotifications.ts` 接入 `"dsh"` 适配器（通过 `postMessage` 桥接宿主），彻底清除 `window.__TAURI__` 调用分支。
3. **切页签零状态丢失与双向桥接（`postMessage`）**：
   - `shell.overlay` 常驻保活 `iframe` + `compose-draft-backup.ts` 实时落盘双保险，确保写信草稿、滚动位置与 SSE 实时流不中断。
   - 启动读取宿主 `data-ds-dark-theme`，对齐瓷白 `#F4F8FC` / 深色 `#090E1A` 背景与品牌主色 `#2563eb`，监听宿主消息实时切换。
   - 扩展 `webui/src/embed-mode.ts`（新增 `"dsh"` 模式）与 `agent-handoff.ts`：画布「交给小原」直写小原对话输入框（剪贴板降级兜底）；草稿批准/驳回回传状态刷新对话卡片；外链交由宿主通过 `window.open(..., '_blank', 'noopener,noreferrer')` 触发 Electron 既有 `setWindowOpenHandler` → `shell.openExternal` 安全打开（不向页面暴露任何 Node/Electron 对象）；`⌘K` 按焦点归属路由（邮箱激活态归邮箱搜索，对话态归宿主）。

### 4.3 端到端用户旅程闭环

| 旅程场景 | 闭环体验设计 |
|---|---|
| **新用户冷启动** | 安装与首启零同步（P12）→ 首次点击「邮件」→ 弹出独立 Electron Coremail 登录窗 → 登录成功后主进程回环写入会话，流式先拉最近 30 封（3 秒内可读可搜），后台异步补齐历史邮件、FTS5 与 19k+ 联系人索引，顶栏胶囊展示实时进度 |
| **日常 AI ↔ 邮件闭环** | 对话卡片点击 0ms `postMessage` 直达画布对应邮件/草稿 → 画布「交给小原」回写对话草稿箱 → AI 生成草稿后用户点击卡片进入受保护画布审阅发送 → 对话卡片实时更新发送结果 |
| **写信中途 Cookie 过期** | 30 天设备信任 Cookie 在写信或发信中途失效时，弹出 Electron 登录窗原地续登，完成后保留当前正文与附件并自动续接操作，不丢失用户输入 |
| **离线 / 内外网切换** | 断网或外网不可达 Coremail 时，顶栏同步胶囊静默切换为「离线缓存模式」，本地 SQLite FTS5 搜索、邮件阅读与草稿编辑照常可用，不反复弹登录窗打扰 |
| **IAM 登出与切号** | IAM 登出或切换员工账号时立即 fail-closed 卸载当前邮箱服务、断开 SSE、隐藏画布并隔离对应 `<iamPrincipalHash>` 目录与 Electron partition，零跨账号泄漏 |
| **少量老用户迁移** | 对话触发 `mail-migrate` Skill → 引导关闭旧端 → 只读迁入策略/规则/模板/待办/知识/未发草稿 → 邮件正文走新端增量同步 |

## 5. 认证、安全边界与平台宪法合规

1. **双层认证、Electron ↔ Host 跨进程回传与主体隔离（R7 / R8 / P3 / P4）**：
   - **DSH `webServer.register` 路由鉴权策略**：鉴于 DSH Web 路由默认要求鉴权，且 `iframe` 静态页（`/forge-mail/app/*`）与 `EventSource`（`/api/forge-mail/events`）无法携带自定义 `Authorization` 头，`/forge-mail/app/*` 与 `/api/forge-mail/*` 显式按插件自鉴权模式（`auth: 'anonymous'`）注册，并由 `auth-bridge.mjs` 在路由前置统一执行 **同源 Origin/Referer 校验 + CSRF 令牌校验（写操作）+ `ctx.iam` 员工登录态 fail-closed 校验**，既杜绝 401 误拦，又防止跨站与未登录访问。
   - **Electron ↔ DSH Host 跨进程会话回传协议**：Electron 主进程与 DSH Host 为双进程架构。复用 `services/forge-desktop/src/iam-login.mjs` 独立窗口范式，按主体使用 `persist:forge-mail-<iamPrincipalHash>` 持久 partition 保留 30 天设备信任 Cookie；登录成功后由 Electron 主进程提取 `{ sid, cookies, mailHost, account }`，通过 `workspaceSession.fetch` 携带一次性桌面桥接密钥头回环 `POST /api/forge-mail/auth/desktop-session` 写入 `ctx.credentials`（底层 `forge-core-credentials-keychain` 采用 SQLite 加密信封存储，无 Windows 凭据管理器 2560 字节截断限制）；日志、视图与模型上下文零凭据暴露（P8）。
   - **桌面托盘、徽标与 OS 通知联动**：`services/forge-desktop` 订阅 DSH Host 的 `/api/forge-mail/events`（SSE）或摘要端点聚合未读/待审角标并触发 OS 通知；点击通知通过主窗口路由参数 / `postMessage` 直达目标邮件或草稿审阅页，全程不向渲染页暴露 Electron/Node 对象。
   - **安全边界声明（P4）**：本方案防范未授权网络访问、跨 IAM 账号会话串号、AI 越权发信与恶意邮件 HTML 脚本注入；不防范同一本机 OS 用户下具备同权进程/磁盘访问能力的恶意程序读取本机文件。
2. **三项发信与渲染安全硬红线**：
   - **人工审批不可绕过**：模型工具仅提供只读查询或写本地草稿（`mail_draft_preview`），批准与发送仅允许在受保护画布内人工点击。
   - **受保护收件人策略 fail-closed + 四段回读核验**：保留既有受保护收件人校验与发信后四段回读核验机制；投递状态未明时标记等待只读核验，严禁盲目重发。
   - **双层 iframe 隔离**：外层 `/forge-mail/app/` 隔离 SPA 样式；内层邮件正文强制使用受限 `sandbox` iframe + 严格 CSP（默认拦截外链追踪像素，禁止访问 `/api/forge-mail/*` 与 `window.parent.postMessage`）。
3. **工程契约全量对齐（P5 / P6 / P7 / P11 / P12）**：
   - **P5**：统一错误码枚举与单一读取口，严禁吞掉真实异常映射为通用业务码。
   - **P6**：登录、增量同步、草稿审批具备显式状态机与单飞/串行并发控制，不确定态 fail-closed。
   - **P7**：宿主持久化为唯一真源；画布 `localStorage` 仅存轻量 UI 偏好，严禁反向回写宿主配置。
   - **P11**：Coremail 服务器地址与邮箱后缀登记于 `services/forge-desktop/enterprise-config.mjs` 的 `plugin.mail` 命名空间，运行期通过 `forgeEnterpriseBase.mail` 与 `ctx.fiber.rawConfig` 读取并注入 `CoremailGateway`（彻底替代旧 `product-profile.js`）。
   - **P12 & R2**：安装与首启主路径同步调用数为 0；初期在 `deploy/build.json` 中保持 `disabledExtensions` 或仅市场按需安装，达标后再评估默认启用。

## 6. 分阶段实施计划与验收门禁

| 阶段 | 核心交付 | 退出验收标准 |
|---|---|---|
| Stage 1：设计准入、新模型与 Fastify 桥接迁入 | 登记 `docs/design/plugins/forge-mail.md`；建立 `packages/forge-plugin-mail/`，落地全新 `${DSH_HOME}/forge-mail/<iamPrincipalHash>/` Schema、从 `src/adapters/sidecar/server.js` + `src/webui/routes/` 抽取无端口监听的 Fastify 路由桥接 `webServer.register`（裁撤 `Hindsight`/`desktop-events.js`，保留 `approval-container.js` 与 `situations/contexts`）、替换 `product-profile.js` 为 `forgeEnterpriseBase.mail` 注入、落地 `auth-bridge.mjs`（`ctx.iam` + 同源/CSRF + `/api/forge-mail/auth/desktop-session` → `ctx.credentials`）、`tools.mjs`（含 `conversation_id` 关联）、受保护收件人 fail-closed 与四段回读核验；同步编写 `skills/mail/` 与 `skills/mail-migrate/` | `pnpm --filter @heluo/forge-plugin-mail test` 与 `pnpm check` 全绿；离线桩断言安装与首启主路径同步调用数为 0；P2/P3/P5/P6/P8/P11/P12 与 `sensitive-scan` 验签通过 |
| Stage 2：无壳画布融合与原生薄插件 | 迁入 `webui/` 并去壳（统一 `apiBase` 替换 `App.tsx`/`realtime.ts`/`local-session.ts` 硬编码 `/api/*`、清理 `/api/update/*`、`hostSurface.ts`/`nativeNotifications.ts` 切至 `"dsh"` 适配器并去 `__TAURI__`、40px 安全区顶栏、窄屏折叠、收件箱文件夹下拉、深浅色同步、嵌套正文 sandbox iframe、`embed-mode.ts` `"dsh"` 与 `agent-handoff.ts` 升级、`build-webui.mjs`）；实现薄 `client.js`（`sidebar.panellist`、`main` + `shell.overlay` 保活 iframe、`tool.call.toolview` / `conversation.chat.turnTail`、`conversation.input.right`、`settings.section`） | 隔离 DSH Profile 实测零双排菜单、零双顶栏、Windows/macOS 零窗控遮挡、反代前缀下 API/SSE 全通、切页不丢草稿、对话卡片→画布审阅→回刷卡片状态全闭环；通过 P1/P7/P10 结构守卫 |
| Stage 3：Electron 原生壳联动与出包登记 | 在 `services/forge-desktop` 接入按 `iamPrincipalHash` 隔离的持久化 Coremail 登录窗与回环会话回传、订阅 `/api/forge-mail/events` 聚合未读/待审角标至统一托盘与系统徽标、OS 通知点击直达画布目标邮件/草稿；完成 `enterprise-config.mjs` 与 `deploy/build.json` 登记，并将 `build-webui.mjs` 与第三方依赖闭包接入 `scripts/build-enterprise-bundle.mjs` / `scripts/check-bundle-tarballs.mjs` | macOS 与 Windows 隔离环境实测托盘态 P0/待审批提醒点击直达、30 天 Cookie 留存与中途续登不丢草稿、IAM 切号零串号、离线缓存降级与 `mail-migrate` Skill 端到端通过；全仓 `check:static` 保持秒级离线通过 |
| Stage 4：试点验收与旧仓归档 | 产出含 `@heluo/forge-plugin-mail` 的试点安装包并完成双网实机试点；达标后归档原独立 Coremail 仓库为只读 | 满足定量退出门槛（首屏可用 <3s、FTS5 搜索 P95 <200ms、双网实机连续试点零 P0 事故且具备回滚开关），全量研发、CI 与发版收敛至 `heluo-forge` 单仓 |

## 7. 待确认事项

| 问题 | 回答责任方 | 截止门禁 |
|---|---|---|
| 是否在 `packages/forge-plugin-mail/bin/` 保留轻量本地 CLI 入口以兼容外部终端 Agent，或完全收敛为 DSH 内置模型工具 | 项目负责人 | Stage 1 启动前 |
| 试点验收阶段是否需要为离线环境提供可选的 OCR 扩展包，或确认默认员工包永久不含 `tesseract.js` | 项目负责人 | Stage 3 出包前 |
