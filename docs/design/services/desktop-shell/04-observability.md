# 桌面壳可观测性与诊断日志

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025D |
| 文档名称 | 桌面壳可观测性与诊断日志 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | G2 |

> 所属主设计：[河洛桌面壳详细设计](../desktop-shell.md)（CORP-DSH-DESIGN-025）。承接原 §9 可观测性。
> 维护约定：日常功能或修复 PR 直接更新本文件对应条目，**无需递增版本号或修改主文档日期**；版本号仅在里程碑归档或架构大改时统一递增。

## 9. 可观测性

启用[桌面数据采集](../../client-data-collection.md)的员工包在资产校验成功后启用后台队列。壳只与自有 profile 的子进程通信，ES 密钥只在 Host 读取。工作台未启动时，已有应用事件留在队列等待恢复。渲染进程和运行时异常退出按[进程退出分类](../../client-data-collection.md#进程退出与模型错误)记录来源、原因及可用的退出码。正常退出和用户重载无响应页面引发的主动终止不计入。关闭采集不改变本节日志与故障恢复行为。

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| 启动 | 应用版本、平台、窗口外观（`traffic-lights`、`caption` 或 `system`）、内置 DSH 版本；Electron、Node 与处理器架构另由入口记一行 | 事件日志 | 最近 7 天 |
| 再次启动与被拒的第二份实例 | — | 事件日志 | 同上 |
| 运行期间员工包被覆盖后的再次启动 | `app.package-replaced`（发现时一行，不带路径）；同意重启时另有 `app.relaunch`（原因 `package-replaced`）；登记失败为 `app.relaunch-failed` | 事件日志 | 同上 |
| 首启结论 | 是否执行（开始一行带员工包版本）、安装器的退出码、结论与各步耗时；首启日志的完整条目另记壳侧阶段耗时（员工包校验、准备、安装器总时长、收尾） | 事件日志；安装器的结论、回显、警告与各步耗时及壳侧耗时在首启日志 | 同上 |
| 状态迁移 | 阶段、错误码 | 事件日志 | 同上 |
| 启动耗时 | 每次启动在工作台页面加载完成或失败后一行 `startup.timing`：结论、自开始启动起的总时长（`bootMs`），窗口首次显示的时刻（`windowReadyMs`，自主进程运行时的计时起点起），登录 shell 环境的来源（`envSource`：`cache` 用留存答案、`live` 本次询问、`fallback` 沿用图形进程环境；Windows 没有登录 shell，不记），以及登录 shell 环境、员工包校验（`assetsVerifyMs`）、首启、profile 核对、更新检查、本机服务启动与页面加载各阶段实际发生的时长（毫秒，未发生的不记；员工包校验复用启动内的单飞结果，只在真正读取并核对文件时计时）；安装器的分步耗时随首启结论（`first-run.done`）和启动失败的错误明细（`shell.failure`）记录；安装器内部的 `zoneplan`、`prepare`、`xiaoyuan`、`zone`、`finish` 等阶段与壳侧 `assets`/`prepare`/`installer`/`finish` 阶段一并用于把首启时间对到具体步骤 | 事件日志；安装器分步耗时另随完整结论写入首启日志 | 同上 |
| 日常核验 | `startup.timing` 记录 CLI 登记准备（`cliPrepareMs`，包含等待员工包）、目录读取与摘要（`treeHashMs`）、核验进程启动至取得真实版本（`hostVersionMs`）。`dumpConfigMs` 由同一子进程在调用 `--dump-config` 前后直接计时，不含创建进程、等待进程退出或父进程收尾。缺少计时回执时省略该字段。 | 事件日志 | 同上 |
| 预装配 profile 落位 | 随包携带模板且 profile 目录不存在时记一行 `first-run.template`：`staged`（info，带 `ms`、`files`、`links`，清掉了被杀死的上一次首启留下的临时目录时另带 `reclaimed`；本机 store 路径只交给安装器，不入日志）或 `failed`（warn，带 `ms` 与 `code`，如 `PROFILE_TEMPLATE_ARCHIVE_REJECTED`（归档缺失、摘要不符或无法解包）、`PROFILE_TEMPLATE_LINK_UNSAFE`、`PROFILE_TEMPLATE_STORE_UNKNOWN`、`PROFILE_TEMPLATE_PATHS_REMAIN`）；因身份不符跳过时记 `skipped` 与 `reason`。未携带模板时不记，壳侧耗时也不新增 `template` 项。 | 事件日志；`first-run.done` 的壳侧耗时多一项 `template` | 同上 |
| 工作台启动 | `orphanReclaimMs` 记录启动前按租约核对和回收残留进程的耗时。`runtimeMs` 包括未结束的核验等待（`verifyWaitMs`）、启动调用（`hostSpawnMs`）和调用返回至 Host 发布地址或报告失败的耗时（`hostReadyMs`）。`hostProcessInitMs` 为 Host 子进程自启动至进入引导入口的耗时（`process.uptime()`），`hostHookSetupMs` 为挂载物理路径层与延迟 Office 引擎钩子的耗时，`hostModuleLoadMs` 是 Host 内导入 DSH 入口模块的时间，不包括随后 `runCli` 内部动态加载的模块。`handoffMs` 为地址发布后到工作台导航前的等待。各项存在包含与重叠关系，不能累加。 | 事件日志 | 同上 |
| 编译缓存 | `startup.timing` 的 `compileCacheEnabled` 表示 Host 导入入口时 Node 是否已启用编译缓存，不能据此判断命中。Windows 在页面加载后异步写盘，收到回执时另记 `runtime.cache-flush`，含 `cacheFlushMs` 和 `status`（`ok` 表示调用返回，`failed` 表示调用抛错）。未收到回执时不推断成功。 | 事件日志 | 同上 |
| 后台 PATH 处理 | 支持拆分的延后任务在完成时另记 `cli.path`，含 `cliPathMs` 与登记状态，工作台不等待该任务 | 事件日志 | 同上 |
| 安装耗时 | Windows NSIS 安装器以自身 tick 计时总耗时、进程检测、旧卸载器执行、旧归档搬运与恢复、目录搬移、残留清扫、归档写出、`heluo-7za` 每次尝试的解压耗时、写卸载器、尝试次数与退出码以及文件安装阶段，并以 `oldDirMoved` 记录旧版顶层条目是否按目录级改名搬走、`processPrompted` 与 `processPromptMs` 记录进程检测是否弹过提示及等待耗时、`finalizeMs` 记录文件安装后的收尾阶段；成功路径在安装段收尾（注册表信息与快捷方式之后）写回执，解压失败与关键文件缺失路径在退出前写，写入 `$INSTDIR\resources\install-timing.json`；只含耗时、计数、布尔值、受控阶段名与盘符，不含用户名路径或 7za 原始输出。应用启动时读取该回执并随即删除，向首启日志写一行 `install.timing`，后续启动不再重复；回执缺失或格式不符时忽略且不删除。需要首启且存在回执时，Windows 在首启完成并启动工作区后另在旁路读取安装盘介质类型与已登记杀软产品（不抢占首启关键路径），向首启日志补一行 `install.environment` 并附探测耗时 `probeMs`，探测失败不阻塞启动，只保留受控字词与截断后的产品名 | 安装目录回执；首启日志 | 随安装目录/应用数据 |
| 本机服务进程 | 每次请求退出（信号）与观察到的退出（退出码、信号） | 事件日志 | 同上 |
| 遗留进程核验与回收 | 来源（租约或端口）、结论（`runtime.orphan-reclaimed`、`runtime.port-owned-by-other`、`runtime.orphan-reclaim-denied`、`runtime.orphan-lease-stale`、`runtime.orphan-reclaim-failed`）与进程号；租约写入失败的受控错误码。冲突的占用者类型与处理结论另记入首启日志，不含任何第三方命令行 | 事件日志 | 同上 |
| 状态页与工作区页面 | 状态页显示的状态与错误码；工作台就绪的源与首个主文档的状态码；加载失败的 Chromium 错误码 | 事件日志 | 同上 |
| 页面报错 | 哪个页面（状态页或工作区）、级别与文本——警告与错误默认记，页面的普通输出只在 `debug` 级；渲染进程消失的原因与退出码 | 事件日志 | 同上 |
| 渲染进程恢复 | 渲染进程结束的页面与原因；自动重载的代码、尝试次数与退避、熔断（`renderer.crash-loop`）、状态页重载与状态页熔断、无响应（`renderer.unresponsive`）、超时（`renderer.unresponsive-timeout`）、后台保留（`renderer.unresponsive-pending`）、提示期间恢复（`renderer.unresponsive-recovered`）、恢复响应（`renderer.responsive`）、继续等待与用户重载；更新期间推迟后恢复（`renderer.recovery-resumed`）；工作台重载（`workspace.reload`）只记 origin 与是否用户发起，服务已退出而重启记 `workspace.reload-restart`；熔断的完整记载（错误码、原因、退出码与 workbench origin）写入首启日志 | 事件日志；首启日志 | 同上 |
| 更新 | 检查结果（状态、版本、是否强制、错误码）、下载结果（含被取消）、浮层与托盘上执行的更新动作（含取消下载）、执行的交接动作、安装失败码 | 事件日志 | 同上 |
| 企业登录 | 打开、Host 拒绝时的错误码、结束原因；按需诊断的结论；登录模块加载失败（`iam.login-load-failed`，只记错误码，下一次请求重新加载）；会话保留开启时结束事件另带 `kept` 与 `iamPages`（认证视图提交的身份平台页面数，为零即本次登录没有出现身份平台页面） | 事件日志 | 同上 |
| 受信打开与会话保留 | `iam.trusted-open`：每次请求的插件、地址的 origin、时刻与结果（`opened` 或拒绝码）；`iam.trusted-open-finish`：窗口结束的结果（`callback`、`cancelled`、`blocked`、`released`、`failed`）与身份平台页面数，失败另带受控错误码；`iam.session`：保留会话的释放与原因；`iam.channel`：答复发不出去或开窗抛出时的受控错误码。不记地址的路径与查询串 | 事件日志 | 同上 |
| 外部链接 | 交给系统浏览器的地址的 origin；打不开时的错误码 | 事件日志；失败另记入首启日志 | 同上 |
| 主窗口几何记录 | `window.state-error` 的受控错误码：读取失败（`WINDOW_STATE_UNREADABLE`）、内容损坏（`WINDOW_STATE_INVALID`）、写入失败（`WINDOW_STATE_UNWRITABLE`） | 事件日志 | 同上 |
| 菜单命令分发与设置契约 | 过期/不可用菜单项被实时二次校验拒绝记 `menu.command-rejected`（命令 ID、来源、原因）；同步或异步执行异常记 `menu.command-failed`（命令 ID、来源、受控消息）；工作台「设置…」契约不可用、执行失败或非受信源记 `menu.settings-open-failed`（受控错误码、来源） | 事件日志 | 同上 |
| 桌面原生交互 | `openAtLogin.changed`/`openAtLogin.failed`、`hotkey.changed`/`hotkey.conflict`、`workspace.zoom`、`contextMenu.copy-link-failed`、`native.preferences` 的受控错误码；只记事件与状态，不记链接地址或敏感字段 | 事件日志 | 同上 |
| 失败与退出 | 错误码、所处阶段（首启或工作台）、说明；退出的入口（托盘、系统、关窗、更新）与当时是否有首启或本机服务在运行 | 事件日志；完整记载在首启日志 | 同上 |
| 登录 shell 环境不可用 | `SHELL_ENV_UNAVAILABLE`、退到了哪一步、退出码与标准错误 | 事件日志 | 同上 |
| 登录 shell 环境重新询问 | `shell-env.refreshed`：与本次启动所用差量相比变化的变量个数。只计数，不记变量名与取值 | 事件日志（`debug`） | 同上 |
| 无人接住的异常 | `uncaughtException` 与 `unhandledRejection` 的消息与堆栈；入口自身启动失败 | 事件日志 | 同上 |
| 首启日志 | 安装器的结论、回显与警告；本机服务启动失败或导致应用退出的失败的错误码、说明、退出码或信号、两路输出的尾部 | 应用数据目录下的 `logs/first-run.log`（超 2 MiB 轮转为 `first-run.1.log`） | 随应用数据 |

launch URL 的查询串与片段、客户端密钥、环境变量取值不进入任何事件，也不进入日志；日志里本机服务的输出中，任何地址的查询串与片段、任何 `token=` 的值都被抹去。事件日志只记 origin、不记地址：加载失败的 Chromium 错误可能带着完整的 launch 地址，只重复它的错误码；企业登录的授权地址、状态与一次性代码都不记。
