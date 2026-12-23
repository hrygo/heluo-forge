# Coremail 单仓原生迁移与融合体验实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-050 |
| 文档名称 | Coremail 单仓原生迁移与融合体验实施方案 |
| 版本 | V0.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 适用范围 | 小原 Work（`heluo-forge`）单仓原生迁移 Coremail 邮件工作台，涵盖 `@heluo/forge-plugin-mail` 插件、无壳 HTML 画布融合及 `services/forge-desktop` 桌面壳联动 |
| 最后更新 | 2026-12-24 |
| 门禁 | 按 Stage 1–4 阶段验收标准与 CORP-DSH-ENG-003 P1–P12 守卫逐项验收；未达开箱即用与 UI 零困扰红线前严禁正式版默认启用 |

> 编制依据：2026-12-24 核验 `heluo-forge` 主干（`services/forge-desktop`、`packages/forge-plugin-devops-workbench`、`packages/forge-plugin-skills-manager`、`deploy/build.json`）及既有 Coremail 独立邮件客户端源码，结合[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)（CORP-DSH-ARCH-011）与[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003）制定本迁移方案。本文档为实施计划草案，尚未进入代码实施与企业真机联调。
>
> 关联文档：[平台化拓展指导纲领](../architecture/platform-extensibility-charter.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)、[企业配置声明与读取机制](../architecture/enterprise-config.md)、[桌面扩展统一通道实施方案](2026-12-13-desktop-extensions-single-lane.md)、[设计索引](../design/README.md)、[项目协作规范](../../AGENTS.md)。

## 1. 结论与迁移决策

为彻底消除小原 Work 集成外部 Coremail 客户端导致的双排菜单、双顶栏、双桌面壳割裂及跨仓版本锁步成本，采用 **「`heluo-forge` 单仓维护 + DSH 原生薄插件 + 无壳 HTML 邮件画布 + 同源嵌入式数据平面」** 方案：

1. **单仓一体化维护**：在 `heluo-forge` 新增独立扩展包 `packages/forge-plugin-mail/`（`@heluo/forge-plugin-mail`），一次性迁入 Coremail 核心领域引擎与成熟 HTML/React 邮件画布，同时裁撤独立桌面壳、独立安装升级器与外部桥接插件；验收完成后归档原独立 Coremail 仓库。
2. **混合原生 UI 切分（15% 原生插件 + 85% 无壳 HTML 画布）**：
   - **15% 高频入口与联动走 DSH 原生插件（薄 `client.js`）**：左侧主导航唯一入口「邮件」+ 实时角标、对话流邮件摘要/草稿待审批卡片、输入框轻量引用入口、统一设置页（`设置 → 邮箱`）。
   - **85% 重交互邮件界面保留独立构建的 HTML/React 画布**：由 Host `ctx.webServer` 同源托管在 `/forge-mail/app/`，通过隔离 `iframe` 嵌入主内容区，既完整复用既有阅读/搜索/线程/写信/受控审批能力，又以 DOM/CSS 硬隔离防止外部邮件 HTML 污染小原 Work 宿主界面。
3. **无壳融合体验（消灭双排菜单）**：移除画布内独立 `Header` 与左侧 `Sidebar`，顶部合并为单一 40px 融合导航条（对齐 `window-chrome.mjs` `OVERLAY_HEIGHT = 40`），与宿主实时同步深浅主题与双向 `postMessage` 联动。

## 2. 单仓迁移范围与裁撤清单

迁移坚持「只搬核心资产，直接丢弃独立客户端历史包袱」原则：

| 原 Coremail 模块 | 迁移处置 | 目标归属与替代方案 |
|---|---|---|
| 核心领域引擎与数据平面（SQLite WAL/FTS5、Coremail HTTP 协议、增量同步、草稿审批状态机、受保护收件人策略、附件文本解析） | **迁入** | `packages/forge-plugin-mail/src/core/`，由 Host 直接加载 |
| 邮件 WebUI（React + TypeScript + Vite） | **迁入并去壳** | `packages/forge-plugin-mail/webui/`，构建确定性产物至 `assets/app/` |
| 邮件 Skill 剧本 | **精简迁入** | `packages/forge-plugin-mail/skills/mail/`，改为编排原生模型工具 `mail_*` |
| 独立 Tauri 桌面壳 | **彻底裁撤** | 窗口、托盘、通知、徽标与 Coremail 登录窗收口至 `services/forge-desktop`（Electron） |
| 既有外部 Coremail 桥接插件与悬浮面板 | **彻底裁撤** | 由 `@heluo/forge-plugin-mail` 原生薄 `client.js` + 同源画布取代 |
| 独立安装/更新/升级/发布引擎与 Playwright 兼容层 | **彻底裁撤** | 随小原 Work 统一员工包与插件市场分发；登录改走 Electron 独立持久化窗口 |
| 独立品牌构建脚本 | **彻底裁撤** | 统一消费 `@heluo/forge-core-brand` 品牌与视觉令牌 |

## 3. 单仓目录结构设计

沿用 `packages/forge-plugin-skills-manager` 已在仓库落地的「源码 + 确定性静态构建产物 + `check-generated.mjs` 一致性守卫」范式，并满足 `CORP-DSH-ENG-003` P1–P12 规范：

```text
heluo-forge/
├── packages/
│   └── forge-plugin-mail/                  # @heluo/forge-plugin-mail
│       ├── package.json                    # engines.dsh >= 0.3.0-rc.2, peer: @heluo/forge-enterprise-bundle
│       ├── cordis.patch.yml                # cordis:group 强依赖 forgeEnterpriseBase@0.1.0
│       ├── client.js                       # 【15% 原生 UI】无打包单文件薄插件（满足 P1）
│       ├── src/
│       │   ├── index.mjs                   # Cordis 薄装配入口（满足 P2）
│       │   ├── service.mjs                 # 无状态业务门面，协调 core/ 与认证/凭据
│       │   ├── http.mjs                    # 同源路由：/api/forge-mail/* + 托管 /forge-mail/app/*
│       │   ├── tools.mjs                   # 模型工具：mail_search / read / todos / draft_preview / send
│       │   ├── auth-bridge.mjs             # 强校验 ctx.iam + Coremail 会话走 ctx.credentials
│       │   └── core/                       # 迁自 Coremail 的纯领域引擎与 SQLite 数据平面
│       ├── webui/                          # 【85% HTML 画布源码】React + TS + Vite（无壳融合版）
│       ├── assets/
│       │   └── app/                        # webui 确定性静态构建产物（供 /forge-mail/app/ 托管）
│       ├── skills/mail/                    # 随包邮件 Skill
│       ├── scripts/
│       │   ├── build-webui.mjs             # 构建 webui → assets/app/
│       │   └── check-generated.mjs         # 接入根 pnpm check:static 校验产物一致性
│       ├── docs/DETAIL.{zh,}.md            # P10 面向终端用户的简洁中英文详情页
│       ├── locale/{zh,en}.json
│       └── test/                           # 单测 + P1/P2/P8 结构与安全守卫
└── services/
    └── forge-desktop/                      # 仅做通用壳能力增强，不侵入邮件业务逻辑
        ├── enterprise-config.mjs           # 登记 plugin.mail 命名空间与扩展角色
        └── src/                            # 通用持久化独立登录窗（供 Coremail 复用）+ 托盘/徽标聚合
```

## 4. UI 融合架构与双向联动契约

### 4.1 原生插件 UI（薄 `client.js`）

| 挂载槽位（DSH Slot） | 职责边界 |
|---|---|
| 左侧主导航入口 | 仅占 1 个一级图标「邮件」+ 实时未读/待审批角标；点击切入全画布邮件工作区 |
| 对话流工具卡片（`tool.call.toolview` / `turnTail`） | 对话内直接呈现邮件摘要卡、待办卡与草稿待审阅卡；点击直达画布对应邮件或草稿审阅页 |
| 输入框轻入口（`conversation.input.left`） | 仅保留极简「引用邮件/线程」选择器，彻底移除重型悬浮面板 |
| 统一设置页（`settings.section`） | `设置 → 邮箱`：展示 Coremail 账号状态、一键登录/重登、同步频率、通知/隐私偏好与受保护收件人策略 |

### 4.2 无壳 HTML 画布改造要点

1. **移除双侧栏与双顶栏**：删除画布内独立 `Header`（Logo、版本号、独立更新弹窗）与左侧 `Sidebar`。
2. **顶部 40px 融合导航条**（与 `window-chrome.mjs` `OVERLAY_HEIGHT = 40` 等高对齐）：
   - 左侧分段 Tab：今日 · 收件箱 (N) · 已发送 · 草稿箱 (M) · 行动项 · 知识；
   - 中间全局搜索框（⌘K）；
   - 右侧「写邮件」主按钮 + 同步状态小胶囊 + 「⚙」直达宿主 `设置 → 邮箱`。
3. **零色差主题同步**：启动读取宿主 `data-ds-dark-theme`，对齐瓷白 `#F4F8FC` / 深色 `#090E1A` 背景与品牌主色 `#2563eb`，监听宿主 `postMessage` 实时切换。
4. **同源双向桥接（`postMessage`）**：
   - 画布 → 宿主：点击「交给小原」将结构化邮件/线程上下文直接写入小原 Work 对话草稿箱（不自动发送）；实时上报 `{ unreadPriority, unreadTotal, awaitingDrafts }` 驱动侧栏角标、托盘与徽标；外链交由宿主 `shell.openExternal` 打开。
   - 宿主 → 画布：对话卡片点击或系统通知点击通过 `postMessage` 毫秒级路由至目标邮件或草稿审阅页，零进程冷启动延迟。

## 5. 认证、安全边界与平台宪法合规

1. **双层认证边界（R7 / R8 / P3）**：
   - 准入层：所有 `/api/forge-mail/*`、模型工具与后台同步必须先通过 `ctx.iam` 员工身份校验；IAM 缺失、未就绪、登出或切号时一律 fail-closed 拒绝并隔离邮箱访问。
   - Coremail 会话层：Coremail 无 IAM SSO，调用 `services/forge-desktop` 提供的独立持久化 Electron `BrowserWindow` session partition（保留 30 天设备信任 Cookie）完成登录，加密会话存入 `ctx.credentials`；日志、视图与模型上下文零凭据暴露。
2. **草稿人工审批硬红线**：
   - 模型工具仅提供只读查询或写本地草稿（`mail_draft_preview`）；批准与发送仅允许在受保护 HTML 审阅画布内由用户人工点击，任何对话确认、工具参数或系统通知快捷按钮均不可替代界面批准。
3. **启动零阻塞与配置统一（P11 / P12）**：
   - 安装与小原 Work 首启主路径对邮件执行零同步、零重索引操作；首次打开邮箱或后台空闲时异步唤醒增量同步。
   - Coremail 服务器地址与邮箱后缀登记于 `services/forge-desktop/enterprise-config.mjs` 的 `plugin.mail` 命名空间，通过 `forgeEnterpriseBase.mail` 按网络域注入。
4. **市场优先与灰度门控（R2）**：
   - 初期在 `deploy/build.json` 中保持 `disabledExtensions` 或仅市场按需安装，待完成双网实机验证并满足「开箱即用 + UI 零困扰」红线后再评估默认启用。
5. **存量数据无损继承**：
   - `src/core/` 平滑兼容读取本机既有 Coremail SQLite 数据库，保障老用户历史邮件、待办与知识库零迁移损耗。

## 6. 分阶段实施计划与验收门禁

| 阶段 | 核心交付 | 退出验收标准 |
|---|---|---|
| Stage 1：设计准入与核心迁入 | 登记 `docs/design/plugins/forge-mail.md`；建立 `packages/forge-plugin-mail/`，迁入 Coremail 核心引擎至 `src/core/`，接入 `ctx.iam` 准入、`ctx.credentials`、`/api/forge-mail/*` 与 `tools.mjs` | `pnpm --filter @heluo/forge-plugin-mail test` 与 `pnpm check` 全绿；离线桩断言安装与首启主路径同步调用数为 0；`sensitive-scan` 验签通过 |
| Stage 2：无壳画布与原生薄插件融合 | 迁入 `webui/` 并去壳（40px 融合顶栏、深浅色同步、`postMessage` 桥接、`build-webui.mjs`、`check-generated.mjs`）；实现薄 `client.js`（侧栏入口、画布容器、对话卡片、`设置 → 邮箱`） | 隔离 DSH Profile 实测零双排菜单、零双顶栏、零主题闪烁；对话卡片直达草稿审阅与批准发送闭环跑通；通过 P1/P2/P8/P10 结构守卫 |
| Stage 3：Electron 原生壳联动 | 在 `services/forge-desktop` 接入 Coremail 独立持久化登录窗、聚合未读/待审角标至统一托盘与系统徽标、OS 通知点击直达画布目标邮件/草稿；接入 `enterprise-config.mjs` 与 `deploy/build.json` | macOS 与 Windows 隔离环境实测隐藏托盘态 P0/待审批提醒点击直达、30 天设备信任 Cookie 重启留存、老用户本地邮件库原地继承无损 |
| Stage 4：试点验收与旧仓归档 | 产出含 `@heluo/forge-plugin-mail` 的试点安装包并完成双网实机验收；归档原独立 Coremail 仓库为只读 | 全量研发、CI 与发版收敛至 `heluo-forge` 单仓 |

## 7. 待确认事项

| 问题 | 回答责任方 | 截止门禁 |
|---|---|---|
| 是否在 `packages/forge-plugin-mail/bin/` 保留轻量本地 CLI 入口以兼容外部终端 Agent，或完全收敛为 DSH 内置工具 | 项目负责人 | Stage 1 启动前 |
| 存量老用户本地邮件库路径默认自动探测继承，还是在首次打开「邮件」时弹窗确认导入 | 项目负责人 | Stage 1 启动前 |
| `services/forge-desktop` 独立持久化 Coremail 登录窗的 session partition 生命周期与 IAM 切号清理策略 | 平台组 | Stage 3 评审前 |
