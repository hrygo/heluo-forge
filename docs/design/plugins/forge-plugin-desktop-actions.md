# 小原 Work 系统文件管理器右键菜单详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-037 |
| 文档名称 | 小原 Work 系统文件管理器右键菜单详细设计 |
| 版本 | V0.2 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | 逐模块设计索引登记；本地离线单测；四端实机安装与菜单联调待验收 |
| 模块状态 | 可用（本地离线单测与桌面壳用例通过；四端目标机实机待验） |

> 编制依据：目标 DSH `0.3.0-rc.2` 的客户端接口（`formatFileMention`、`SessionInputResolver.requestDraftInitialization`、`UiWorkspace.openWorkspace`、`IWorkspaces.list/create`）经锁定发行物源码静态读取核验（2026-12-16）；桌面壳 Chromium `executeJavaScript` 投递与系统菜单登记命令（Windows `reg.exe`、macOS `pbs`、UOS/麒麟 desktop 菜单目录）为本地离线单测核验，四端真机未验。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[逐模块设计索引](../README.md)、[桌面壳详细设计](../services/desktop-shell.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)、[Issue #1058](https://github.com/hrygo/heluo-forge/issues/1058)。

## 1. 结论

用户想针对系统文件管理器里的某个文件或文件夹临时发起一次对话时，现有路径要求先在工作区面板手工添加目录再 `@` 文件，操作繁琐。本设计在系统文件管理器右键菜单增加「小原 Work 打开并对话」：右键文件时在新对话输入框中写入 `@` 引用，右键文件夹时把该目录作为工作区并新开对话；动作只写草稿、绝不自动发送。

实现分两层：桌面壳 `services/forge-desktop` 负责系统菜单登记（Windows 注册表、macOS Quick Action、麒麟与 UOS 菜单文件）及启动参数 `--heluo-action file|folder <path...>` 的解析、排队与投递；浏览器客户端插件 `@heluo/forge-plugin-desktop-actions` 负责工作区匹配、冲突弹窗与草稿写入。插件随员工包交付，不修改 DSH 本体，不新增网络、凭据或后端路由。

## 2. 目标与非目标

**目标**

- 右键文件：位于已注册工作区内时在新对话写入 `@相对路径`；位于工作区外时直接写入 `@绝对路径`，不弹确认框。
- 右键文件夹：未注册目录自动创建工作区并新开对话；目录属于已注册工作区（等于工作区根或位于其子目录）时弹窗三选一：复用现有工作区、添加为独立工作区、取消。
- 小原 Work 未运行时自动启动，待工作区页面就绪后执行动作；已运行时经单实例通道转发到现有窗口并置前。
- 只写草稿并聚焦输入框，绝不自动发送。
- 系统菜单为当前用户级登记，无需管理员权限；重复启动幂等，更新可重写，卸载清理；Windows 提供文件夹空白处右键入口并支持多选文件合并到同一新会话。

**非目标**

- 不做应用内文件树的右键菜单，不增加自有面板或独立入口页。
- 不修改 DSH 本体、官方 `apps/desktop` 或企业底座。
- 不新增配置键、密钥、网络请求或后端路由。
- 不自动发送消息，不覆盖用户已有未提交草稿之外的其他会话状态。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 用户体验建议（Issue #1058） | 支撑 | 系统文件管理器右键文件/文件夹发起新对话 |
| 需求基线 N5（仅回环监听） | 支撑 | 桌面壳不新增监听地址；动作经现有窗口内页面执行 |
| 需求基线 S9 / N2（凭据边界） | 支撑 | 不读取、不保存任何凭据 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| `@heluo/forge-enterprise-bundle` | 包（必选 peer） | `workspace:*`，随 profile 精确底座版本 | 底座门控不成立时不加载插件；调度器不接受动作 |
| `react` | 客户端运行时（可选 peer） | `>=18` | 不加载浮层组件与控制器 |
| DSH 客户端服务 | 宿主接口 | `>=0.3.0-rc.2` | 所需服务不可用、或工作区列表 `phase` 尚未到 `ready` 时 `ready()` 为假，动作返回 `false` 等待投递重试；超时记 `context-action.undelivered` |
| 系统文件管理器 | 终端环境 | Windows x64、macOS arm64、Linux ARM64（UOS / 麒麟）、Linux x86_64 | 菜单不出现；未知桌面不写登记文件 |

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | Client 插件（`@heluo/forge-plugin-desktop-actions`）+ 桌面壳模块（`services/forge-desktop`） |
| 运行位置 | 桌面壳主进程登记系统菜单与转发动作；工作区页面内浏览器客户端插件执行动作 |
| 目标 DSH 与 SDK | 仓库根 [.dsh-version](../../../.dsh-version) 锁定的发行版本及同版本声明的客户端服务接口；客户端经 `slots`、`locale` 注入，并经 `ctx.inject` 获取 `conversation`、`sessions`、`workspaces`、`uiWorkspace` |
| 使用的 seam 或服务 | 单实例锁与 `app.on('second-instance')`；`webContents.executeJavaScript`；`window.__heluoDesktopAction(payload)`；`SessionInputResolver.requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' })`；`UiWorkspace.openWorkspace(workspaceId, beforeOpen)`；`IWorkspaces.list.getSnapshot()` / `create({ path })` |
| 不修改的核心 | DSH 运行时与页面、企业底座、其他扩展包 |

### 4.1 系统菜单与启动参数

- 统一动作参数：`<小原 Work 可执行文件> --heluo-action file|folder <绝对路径...>`；`folder` 只接受 1 个路径，`file` 最多 16 个。解析为纯函数 `services/forge-desktop/src/context-action.mjs`，归一化并去掉单次参数内的重复路径，拒绝相对路径、含控制字符的路径与超长参数；非法参数整体拒绝并记 `context-action.rejected`（不记路径）。
- Windows：用户级注册表 `HKCU\Software\Classes\*\shell\HeluoWorkContextAction`、`Directory\shell\HeluoWorkContextAction` 与 `Directory\Background\shell\HeluoWorkContextAction`；文件夹菜单与空白处菜单分别传 `"%1"` 和 `"%V"`，`command` 为 `"<exec>" --heluo-action file|folder "<token>"`，文件菜单文案「小原 Work 打开并对话」，文件夹与空白处菜单文案「小原 Work 作为工作区打开」；卸载由 NSIS `customUnInstall` 删除这三个键。标记命中时额外用 `reg.exe query` 核验三个键仍存在，被清理工具删除的键在下次启动自动重写。
- macOS：免签名 Quick Action `.workflow` 写入 `~/Library/Services/`（文件与文件夹各一个，各自使用独立的 UUID），由 `pbs -update` 刷新；文件 Quick Action 的 `NSSendFileTypes` 用 `public.data`（`public.folder` 继承自 `public.item`，避免右键文件夹同时出现文件菜单），文件夹用 `public.folder`；经 `/usr/bin/open -n '<单引号安全转义的 app>' --args --heluo-action ...` 调起应用。
- Linux：麒麟（UKUI/Peony）写 `~/.local/share/file-manager/actions/*.desktop`（`Type=Action`、`Exec=... --heluo-action <kind> %F`）；UOS（dde-file-manager）写 `~/.local/share/deepin/dde-file-manager/oem-menuextensions/`（`X-DFM-MenuTypes=SingleFile;` / `SingleDir;`）；文件与文件夹菜单文案与 macOS 一致。按 `XDG_CURRENT_DESKTOP` 等环境识别桌面类型，未知桌面不写。
- 登记仅发生在打包模式（`electron.app.isPackaged`），在 `whenReady` 后通过异步 `execFile` 执行（`ensureAsync`），不阻塞首帧；只通过注入的进程执行接口运行 `reg.exe` / `pbs`，失败记日志且不写标记文件。

### 4.2 动作排队与投递

- 冷启动：壳通过单实例锁后解析 `process.argv`，入队并继续正常开窗；工作区页面加载完成时（`workspacePageLoaded`）通知控制器立即投递。
- 热启动：`second-instance` 事件解析参数，入队并置前现有窗口；不另开窗口。
- 文件动作合并：Windows 资源管理器对多选文件按选中数量分别拉起进程（每次只带一个路径），控制器把短时间窗口内（`coalesceMs`，默认 300ms）连续到达的 `file` 动作合并为一次请求，按到达顺序去重并受 `MAX_CONTEXT_ACTION_PATHS = 16` 上限约束；`folder` 动作不与文件合并，并在入队前先提交已收集的文件批次以保持顺序。
- 投递脚本调用页面 `window.__heluoDesktopAction({ id, action, paths })`，仅当插件接受进队列返回 `true`；插件就绪前返回 `false`，控制器按 `retryDelayMs`（默认 250ms）有界重试 `maxAttempts`（默认 40 次），超时移除并记 `context-action.undelivered`。日志只记动作类型、路径数量与排队/重复标记，不记路径。
- 同一动作（类型与去重后路径列表相同）仍在队列时不重复入队。

### 4.3 客户端动作语义

| 动作对象 | 条件 | 行为 |
|---|---|---|
| 文件 | 位于某已注册工作区内（含子目录） | 目标工作区取首个命中文件所属工作区；引用写相对路径（工作区根文件写 `@相对文件名`） |
| 文件 | 不在任何工作区内 | 目标工作区取最近活跃的工作区（按会话 `updatedAt`，否则 `createdAt`，平手取首个）；引用写 `@绝对路径`；不弹窗 |
| 文件 | 无任何工作区 | 提示 `error.noWorkspace`，不打开会话 |
| 文件夹 | 等于某个已注册工作区根 | 直接复用该工作区并新开对话，不预填 `@` 引用，直接聚焦输入框 |
| 文件夹 | 位于某个已注册工作区内部（子目录） | 弹窗三选一：复用该工作区并写 `@相对目录/`；添加为独立工作区后直接新开对话（不预填 `@` 引用，聚焦输入框）；取消不做任何事 |
| 文件夹 | 未注册 | `workspaces.create({ path })` 创建工作区后直接新开对话（不预填 `@` 引用，聚焦输入框）；失败提示 `error.createWorkspace` |

- 引用文本由 `formatFileMention({ path, kind })` 生成：目录尾随 `/`；路径含空白使用 `@"path"`（目录为 `@"path/`）；含双引号或控制字符时不生成并提示 `error.invalidPath`。
- 新会话创建：`uiWorkspace.openWorkspace(workspaceId, beforeOpen)` 的 `beforeOpen(sessionId)` 回调中，经 `sessions.binding(sessionId)` 取绑定，调用 `requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' })` 写入草稿并聚焦输入框；宿主无该接口时退回 `resolver.for(binding.ctx).setDraft(prompt)`；`'blocked'` 或无法写入时按打开失败处理并提示 `error.openSession`。页面代码中没有发送消息的调用。
- 动作串行执行；后到动作入队等待当前动作完成。

## 5. 接口与配置

本扩展不声明企业配置键、环境变量或凭据，不新增 HTTP 路由。

```text
桌面壳：parseContextAction(argv) -> { action: 'file'|'folder', paths: string[] } | null
页面：window.__heluoDesktopAction({ id?: string, action: 'file'|'folder', paths: string[] }) -> boolean
```

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| 无 | — | — | — | 开关随扩展启停；不设自有配置界面 |

插件元数据：`dsh.bundle.patch` 指向 `cordis.patch.yml`，其行挂在声明 `forgeEnterpriseBase: true` 与 `forgeEnterpriseBase@0.1.0: true` 的 `cordis:group` 下；`dsh.client` 声明 `platform: 'web'`、`immediately: true`、`inject: ['slots', 'locale']`。

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| 凭据 | 不读取、不保存 | — | — |
| 用户数据 | 仅在内存中保存待执行动作队列与弹窗状态；系统菜单登记文件写入用户目录 | 进程退出即清空；菜单登记随应用安装/卸载 | 菜单登记失败记日志并下次启动重试（无标记文件） |
| 日志 | 桌面壳日志记 `context-action.received/delivered/undelivered/rejected`、`desktop.integration*`，不记路径与正文 | 随桌面壳事件日志保留策略 | 写日志失败不影响主流程 |

## 7. 流程

```mermaid
flowchart TD
  A[系统菜单点击] --> B{小原 Work 已运行?}
  B -->|否| C[启动应用，解析 --heluo-action]
  B -->|是| D[second-instance 转发参数]
  C --> E[动作入队并正常开窗]
  D --> F[动作入队并置前窗口]
  E --> G{工作区页面已加载且插件就绪?}
  F --> G
  G -->|否，有界重试| G
  G -->|是| H{动作类型}
  H -->|文件| I[匹配工作区并写入相对或绝对 @ 引用]
  H -->|文件夹| J{工作区匹配}
  J -->|未注册| K[创建工作区并新开对话]
  J -->|等于工作区| L[复用工作区新开对话]
  J -->|位于工作区内部| M[弹窗：复用 / 独立 / 取消]
  I --> N[只写草稿并聚焦输入框]
  K --> N
  L --> N
  M -->|复用或独立| N
  M -->|取消| O[结束]
```

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 启动参数非法 | 整体拒绝并记 `context-action.rejected`，正常开窗/置前 | 无动作 | 重新点击菜单 |
| 页面插件未就绪超过 40 次尝试 | 丢弃动作并记 `context-action.undelivered` | 无动作 | 重新点击菜单 |
| 冷启动时工作区列表尚未水合（`phase` 非 `ready`） | `ready()` 返回 `false`，按投递重试等待就绪 | 不弹错误提示 | 列表就绪后自动接受，无需重试菜单 |
| 无可用工作区且右键文件 | 提示 `error.noWorkspace` | 右上角提示 | 添加工作区后重试 |
| 路径含控制字符/双引号或非绝对路径 | 提示 `error.invalidPath`，不打开会话 | 右上角提示 | 更换路径 |
| 创建工作区失败 | 提示 `error.createWorkspace` | 右上角提示 | 检查目录权限后重试 |
| 草稿初始化被阻塞或打开会话失败 | 提示 `error.openSession` | 右上角提示 | 重试或手工操作 |
| 菜单登记命令失败 | 记 `desktop.integration-failed`，不写标记；下次启动重试 | 菜单项可能缺失 | 重启应用或检查系统策略 |

## 9. 可观测性

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| `context-action.received` | `action`、`count`、`queued?`、`duplicate?` | 桌面壳事件日志 | 按日志策略 |
| `context-action.delivered` | `action`、`count` | 同上 | 同上 |
| `context-action.undelivered` | `action`、`reason: 'timeout'` | 同上（warn） | 同上 |
| `context-action.rejected` | `source: 'launch'/'second-instance'`、`reason` | 同上（warn） | 同上 |
| `desktop.integration` / `desktop.integration-partial` / `desktop.integration-failed` | 状态与失败数 | 同上 | 同上 |

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元（插件） | 路径工具、文件/文件夹行为矩阵、弹窗三选一、工作区列表未就绪拒绝、去重与排队、非法载荷、草稿阻塞、浮层渲染与语言分隔符、客户端注册与回收、包形态/显示信息守卫 | `node --test packages/forge-plugin-desktop-actions/test/*.test.mjs` |
| 单元（桌面壳） | 参数解析、单次路径去重与拒绝、冷/热启动入队、多文件窗口合并与 16 路径上限、页面加载后投递、超时丢弃、Windows 文件/文件夹/空白处菜单及注册表存在性核验、异步登记、macOS 文件类型与转义/UUID 独立性、麒麟/UOS 菜单文件生成、幂等与清理、未知桌面不写 | `node --test services/forge-desktop/test/context-action.test.mjs services/forge-desktop/test/desktop-integration.test.mjs` |
| 契约（出包与登记） | 扩展登记表、员工包构建夹具、品牌图标逐字节闭环、显示信息元数据、环境契约清单 | `node --test tests/env-contract.test.mjs tests/build-employee-package.test.mjs tests/brand-assets-closure.test.mjs tests/plugin-display-metadata.test.mjs` |
| 端到端（实机） | 四端目标机右键菜单出现、冷/热启动、首次对话草稿、更新与卸载清理 | 待实机验收，见[验证记录](../verification/forge-plugin-desktop-actions.md) |

## 11. 打包、升级与回退

- 包名 `@heluo/forge-plugin-desktop-actions`，`engines.dsh: ">=0.3.0-rc.2"`，随员工包以 `<role>-plugin/`（`desktop-actions-plugin/`）布局交付；登记在 `services/forge-desktop/enterprise-config.mjs` 的 `DESKTOP_EXTENSIONS`（`role: 'desktop-actions'`、`zoneKey: false`，双网通用、无区域键）。
- `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-desktop-actions` 时随员工包构建；不列时不随包。
- 回退：从 `build.desktopExtensions` 移除并在下一次发布构建生效；已安装终端升级后不再装载客户端插件，桌面壳跳过对 `window.__heluoDesktopAction` 的投递（等待超时后丢弃并记 `undelivered`）；系统菜单项由壳的登记逻辑按当前安装状态更新。卸载安装包时 NSIS 删除当前用户的右键菜单键；macOS 与 Linux 的退回步骤见验证记录未验项。

## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| macOS 免签名 Quick Action 在目标终端首次使用时是否需要用户确认 | 目标终端实机验证 | 菜单项可用性 |
| UOS 与银河麒麟实际文件管理器的菜单文件目录与刷新行为 | 目标终端实机验证 | 菜单项出现与刷新时机 |
| macOS/Linux 卸载时用户级菜单文件是否随安装包卸载器一并清理 | 平台组与打包负责人 | 卸载残留 |
| Windows 资源管理器多选文件时逐进程转发能否在目标机稳定合并、空白处右键 `%V` 传递路径与 macOS 文件夹菜单不再重复 | 目标终端实机验证 | 动作输入范围与菜单显示 |
