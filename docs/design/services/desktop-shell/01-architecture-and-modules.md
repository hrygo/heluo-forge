# 桌面壳模块边界、接口与窗口配置

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025A |
| 文档名称 | 桌面壳模块边界、接口与窗口配置 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | G2 |

> 所属主设计：[河洛桌面壳详细设计](../desktop-shell.md)（CORP-DSH-DESIGN-025）。承接原 §4 扩展形态与边界、§5 接口与配置（含窗口外观与主窗口几何记录；壳内企业认证见 [02-iam-security-and-data.md](02-iam-security-and-data.md)）。
> 维护约定：日常功能或修复 PR 直接更新本文件对应条目，**无需递增版本号或修改主文档日期**；版本号仅在里程碑归档或架构大改时统一递增。

## 4. 扩展形态与边界

| 项 | 内容 |
|---|---|
| 形态 | 独立 Electron 应用，代码位置 `services/forge-desktop/` |
| 运行位置 | 用户本机；子进程为本机 `dsh --profile heluo-desktop` |
| 目标运行时 | Electron 44.11.5（自承载 Node 24.22.3）+ 锁定版 dsh + 随包 pnpm，dsh 自应用归档 `app.asar` 加载；另随包携带供 agent 使用的内置运行时，它不参与壳自身的运行 |
| 使用的 seam | dsh 命令行与 stdout 的 launch URL 行；dsh 公开导出的 `runCli({ packageManager })`，包操作所用的 pnpm 由壳指定为载荷的 Node 运行载荷的 `bin/pnpm.mjs`；安装器模块（`runInit` 入口与 `CAPABILITIES` 能力清单，壳带 `--pnpm-from-host`、`--reinstall-on-store-mismatch` 与 `--pnpm-store` 调用）与 `scriptExec`（壳以应用二进制为 Node 运行插件自带的 CLI）；环境变量 `DSH_PRIMARY_RUNTIME`，上游的工具行按它读取内置运行时的位置；运行时子进程的 IPC 句柄，遥测与底座的受信打开共用它并按消息的通道标签区分（见「壳内企业认证」） |
| 不修改的核心 | DSH 运行时、`heluo-desktop` 之外的一切 profile（含上游预设的 `web`）、上游 `apps/desktop` |

每个模块是一份状态的唯一可写所有者，模块之间不互相 import；装配层只装配，跨模块只经参数与回调传递。装配层指 `src/shell.mjs` 与 `src/shell/` 下的控制器：壳内的状态集中在 `context.mjs`，按唯一写入者分组，控制器可以读任何一组，但只写自己的一组，要改另一组的值时经 `bridge` 请所有者动手。控制器只接收注入的 Electron 接口与共享依赖，不引入 `electron`，离线以替身驱动。

**按需加载的模块**。企业登录（`src/iam-login.mjs`、共用的窗口框架 `src/auth-frame.mjs` 与 `src/iam-window-size.mjs`）、受信打开（`src/trusted-open.mjs`）、IAM 连通性诊断（`src/iam-probe.mjs`）与升级（`src/updater.mjs`、`src/update-notice-state.mjs`）在首次用到时才加载：工作区请求登录、宿主经通道请求受信打开、用户运行诊断、启动读取员工包的更新设置。开窗之前解析的只有入口及其静态导入的模块，日常启动既不登录也不诊断时，这些模块始终不解析。登录会话池（`src/iam-session.mjs`）、宿主状态推送流（`src/iam-events.mjs`）、通道在壳侧的一端（`src/iam-channel.mjs`）与拒绝码声明（`src/trusted-open-codes.mjs`）属于开窗之前解析的那些：它们不开窗口，会话池在员工包开启会话保留时才建立，推送流在壳内登录成功后才订阅。企业登录模块加载期间到达的请求共用同一次加载，只开一个认证窗口；加载失败只记一行 `iam.login-load-failed`，工作台不受影响，下一次请求重新加载。

| 模块 | 职责 | 不负责 |
|---|---|---|
| `src/runtime.mjs` | dsh 子进程的生命周期状态机 | 解析输出、创建窗口 |
| `src/launch-url.mjs` | 从子进程输出取 launch URL 并校验回环；给出这段输出里什么可以保留：地址不带查询串与片段，`token=` 不带值 | 启动进程 |
| `src/loopback.mjs` | 回环地址的唯一判定 | 其他 URL 策略 |
| `src/navigation.mjs` | 窗口对目标地址的处置判定、壳自带页面地址的校验（状态页与屏幕选择器的页内信号以此识别）与权限请求判定（剪贴板写入；屏幕采集只判是不是屏幕、是否来自可信主框架） | 窗口操作；采集请求的其余判定（`display-capture.mjs`） |
| `src/shell-env.mjs` | 登录 shell 环境解析、合并与子进程环境净化；登录 shell 相对图形进程环境的差量，及其加密留存 | 启动 shell（由调用方注入） |
| `src/process.mjs` | 一次性子命令的执行与超时；交给安装器的两个执行器 | 命令内容 |
| `src/embedded-cli.mjs` | dsh 的唯一入口：以 Node 运行，把载荷的 Node 与 pnpm 作为包管理器交给 dsh 的命令行；dsh 自归档加载时，先装好物理路径层与 Windows Office 引擎按需解压钩子再链接 dsh | 窗口、托盘与首启判断 |
| `src/physical-paths.mjs` | dsh 进程里，把交给操作系统的归档路径换成归档旁的解包副本 | 决定哪些文件解包（构建规则的职责）；读取归档内容 |
| `src/office-engine.mjs` | Windows 单文件 Office 引擎归档打包与首次使用按需解压：校验 SHA-256 与磁盘空间，跨进程加锁原子解压至非漫游缓存 `%LOCALAPPDATA%\heluo-forge\office-engine\`，版本与摘要不变时跨升级复用并清理旧槽位 | 修改上游 DSH；非 Windows 目标的引擎布局 |
| `src/primary-runtime.mjs` | 校验随包的内置运行时，给出交给子进程的环境变量 | 读取载荷内容；安装或运行其中的解释器 |
| `src/pnpm-store.mjs` | 当 `profiles/heluo-desktop/node_modules/.modules.yaml` 已存在时，向载荷的 pnpm 问一次它为本机的 profile 解析出的 store 目录，交给首启；尚无 `.modules.yaml` 时跳过探测 | 比对 store（安装器的职责）；修复（安装器的职责） |
| `src/profile-template.mjs` | 构建期预装配的 `heluo-desktop` profile（`resources/profile-template/`）在首启前的落位：按员工包摘要、宿主版本与平台核对模板身份，解压到同卷临时目录并恢复清单内的相对符号链接（不得位于另一条链接或文件之下），向随包 pnpm 询问本机 store，把命名构建机的目录全部改写为本机目录并确认无残留后一次 rename 到位；落位得到的 store 交给安装器做既有预检。任一环节不成立即清理并回落到现场安装，已有 profile 不替换 | 生成模板（构建期 `scripts/build-profile-template.mjs`，经 `stage-desktop-payload.mjs --profile-template` 显式请求）；安装与制品证据核验（安装器的职责） |
| `src/diagnostic.mjs` | 失败时告诉人什么：安装器结论的提取、日志条目、交给状态页的参数；首启日志的体积上限与轮转 | 窗口、日志文件的位置（由装配层给） |
| `src/install-environment.mjs` | Windows 首启旁路探测安装盘介质类型与已登记杀软产品：首启完成并启动工作区后经无壳 PowerShell 读取，显式以 UTF-8 输出并清洗为受控字词与截断后的产品名，调用方记录探测耗时；盘符经分区映射到所属磁盘，解析不到时返回未知；失败或其他平台返回空或未知 | 阻塞启动；记录任意系统路径或原始输出 |
| `src/first-run.mjs` | 企业资产的发现、校验与首启初始化 | 安装细节（委托安装器） |
| `src/lifecycle.mjs` | 关窗、退出与托盘的判定 | 界面 |
| `src/renderer-health.mjs` | 渲染进程结束的滑动窗口与自动重载退避、无响应宽限、熔断判定；时钟与定时器注入 | 结束原因的分类（由 Electron 给出）；页面与服务的操作（由装配层执行） |
| `src/window-chrome.mjs` | 窗口外观的判定：哪些平台隐藏系统标题栏、原生窗口控制按钮的位置与配色、内容尺寸、注入内容页的拖拽与避让样式、系统外观 | 窗口操作本身（由装配层执行） |
| `src/window-state.mjs` | 主窗口上次正常态几何的记录：schema 1 校验、多显示器可见性与按最大交集选屏的初始几何解析、热拔可见性判定、原子读写与受控错误码 | 窗口事件接线与持久化时机（由 `window-controller.mjs` 执行）；认证窗口尺寸（`iam-window-size.mjs`） |
| `src/context-action.mjs` | 系统右键菜单动作参数的纯解析与归一化：`--heluo-action file\|folder <绝对路径...>` 的形状、数量、长度与字符校验，`folder` 只接受单路径，以及待执行动作去重比较 | 入队、执行与日志 |
| `src/desktop-integration.mjs` | 当前用户级系统菜单登记：按平台生成并幂等写入 Windows 用户注册表项、macOS `~/Library/Services` Quick Action、麒麟与 UOS 文件管理器菜单文件，执行登记/刷新命令并维护指纹标记 | 应用目录权限提升、卸载清理（Windows 由 NSIS 卸载宏删除注册表键） |
| `src/log.mjs` | 壳的事件日志：按天一个文件、限期保留、单日体积上限与轮转、一行一条可带什么（地址去查询串与片段、`token=` 去值、名字像密钥的字段只留名字）、无人接住的异常的捕获 | 决定记哪些事件（装配层）；失败与输出尾部的完整记载（`diagnostic.mjs`） |
| `src/updater.mjs` | 内网应用升级的状态机、更新源 URL 校验（默认 `https://`；包内配置 `allowInsecureHttp: true` 时另接受 `http://`，只认布尔 `true`）、清单解析（`latest*.yml`；`latest-linux.json` 按本机架构选取条目，缺本机架构的条目即判清单无效，不回落到另一种架构）与可选的 Ed25519 清单验签、块级差分（`.blockmap`）的区间合并、并发取块与回退整包判定、整包下载的断点续传判定（`.part`）、节流的下载进度报告与取消、SHA-512 校验判定，以及清单可选字段 `releaseNotes` 的纯文本整理 | 网络请求与文件落盘（由注入执行器执行）、直接触发进程退出 |
| `src/update-notice-state.mjs` | 更新提示、延后时间与安装目标的本地记录，核对运行版本与已知安装进程状态 | 更新策略、制品校验与操作执行 |
| `src/update-notice-view.mjs`、`resources/update.html` | 右上角本地浮层、独立沙箱、固定操作信号与焦点处理；下载进度的原位告知（只传数字）与更新摘要的纯文本列表 | 下载、停止工作台与安装权限 |
| `src/display-capture.mjs` | 屏幕采集请求的判定与答复：请求帧、来源、用户手势、是否请求画面与单飞；macOS 15 及以上交给系统选择器，其余平台调用壳的选择器并交付用户选定的一个来源（只含视频）；macOS 15 以下系统已拒绝屏幕录制时给出设置指引；页面消失、窗口关闭时收尾在途请求 | 列出来源与画选择器窗口（`display-picker.mjs`）；权限请求的放行（`navigation.mjs` 与窗口控制器） |
| `src/display-picker.mjs`、`resources/display-picker.html` | 壳自绘的屏幕选择器：按需加载的模态子窗口（零 preload、加固配置），以 `executeJavaScript` 把来源列表作为文本交给页面，页面只以自身文件的页内片段应答（选定序号、取消、去系统设置）；Esc 与关窗即取消；窗口几何随工作区裁剪 | 判定请求是否放行；来源列表与交付（`display-capture.mjs`） |
| `src/shell.mjs` | 装配根：单实例锁、应用事件的接线与启动编排；企业登录、受信打开与屏幕选择器按需加载并各共用一个实例，登录会话池按员工包设置建立；把共享依赖（Electron 接口、状态、日志、登录服务、环境、耗时记录、员工包校验器）交给 `src/shell/` 下的控制器，并让它们经 `bridge` 彼此可达 | 写入状态、业务判断；会话池本身的建立与释放（`iam-session.mjs`） |
| `src/shell/asset-verifier.mjs` | 一次启动的员工包校验：按清单摘要识别当前包，单飞复用同一次异步校验，缓存其可选展示与传输策略设置；重置或强制刷新时丢弃已有答案 | 完整性判定（`first-run.mjs`）；安装与首启 |
| `src/shell/context.mjs` | 壳的状态容器：按唯一写入者分组的初始值 | 任何判定；状态的改写（各控制器只写自己的一组） |
| `src/shell/lifecycle-controller.mjs` | 退出与致命失败：`quit`（先等首启安装、没人读的 profile 核对与命令行修复，中止并有界等待后台工具链对账，最后停 `heluo-desktop` 的本机服务）、`report`、更新交接后的退出；`relaunch`（先向平台登记重新启动，再走 `quit`）；再次启动发现磁盘上的员工包已被覆盖时询问重启（`askRestartAfterReplacement`）；`quitting` 的唯一写入者 | 状态页内的失败呈现、更新策略；员工包是否已被覆盖的判定（`first-run.mjs`） |
| `src/shell/context-action-controller.mjs` | 系统菜单动作队列：受理冷启动、`second-instance` 解析出的动作，短窗口合并连续文件动作为单个去重请求（上限 16 路径）并按路径去重入队；工作区页面加载并就绪后经 `webContents.executeJavaScript` 调用页面 `window.__heluoDesktopAction` 有界重试投递，超时丢弃并记日志，不记路径 | 动作的工作区匹配、弹窗与草稿写入（由页面客户端插件执行） |
| `src/shell/first-run-controller.mjs` | 首启与停住后的恢复：员工包校验与安装（在安装器源码与内置副本逐字节一致时传入 `runtimePatch` 并复用其通过门禁的核验结果）、首启标记、命令行工具及研发工具链的后台对账/修复、重试首启、重试工作台与重置桌面配置 | 安装细节（委托安装器）；工作台进程 |
| `src/shell/workspace-controller.mjs` | 工作台的启动与停止：profile 核对（每次启动一份，与更新答案并行，或复用随包同源安装器带 `runtimePatch` 产出的通过结果）、运行时的创建、停止与有界等待、启动失败后的原地重试、首个工作台页面的加载，以及渲染进程结束后在存活服务上重载页面或重启已退出的服务；受信工作区页面的宿主重启请求先有界停止存活的本机宿主，再原地重试启动并保留窗口 | 更新策略、首启；请求来源与页面注入（窗口控制器）；重启文案与失败状态 |
| `src/shell/window-controller.mjs` | 主窗口与内容视图：开窗、状态页与失败呈现、自愈信号的受理、导航、外链与权限处理器、屏幕采集请求处理器的注册与随窗口注销、尺寸与全屏跟随、焦点、更新浮层的快捷键入口，以及渲染进程结束与无响应的处置；工作区页面加载后注入受限桌面重启桥 | 更新策略；凭据；宿主进程停止与重启（工作台控制器）；重启失败呈现 |
| `src/desktop-commands.mjs` | 桌面端统一命令模型（无 Electron 依赖）：单一事实源声明应用/托盘/帮助菜单命令、显隐与启用谓词、版本号规范化格式化、各界面变更修订键（revision key）及显式版本化工作台设置契约脚本（`window.__heluoDesktopCommand` v1） | 菜单渲染、窗口操作与状态写入 |
| `src/shell/application-menu.mjs` | macOS 原生中文应用菜单薄适配层：消费 `desktop-commands.mjs` 的解析结果、保留系统原生 `role` 项，按修订键缓存重建并将点击统一转交 `dispatchCommand` | 命令状态判定、业务执行与窗口操作 |
| `src/shell/tray-controller.mjs` | 统一菜单与托盘控制器：提供单一状态刷新入口（`syncMenus` / `refreshTray`）与统一命令分发器（`dispatchCommand`，含实时二次校验、同步/异步异常捕获与受控日志），按修订键增量更新托盘、macOS 应用菜单及 Windows/Linux 无托盘「帮助」菜单 | 更新判定、窗口内容 |
| `src/shell/update-controller.mjs` | 更新的状态机：更新器解析、开窗时预取并被工作台启动消费的检查、周期与手动检查、下载（进度报告的转达、取消）与重试、右上角提示、强制更新的状态页与安装交接；DMG 与 deb 交接打开安装包前先问退出，打开后退出 | 清单与制品校验（`updater.mjs`）；提示与延后的记录（`update-notice-state.mjs`） |
| `src/shell/environment.mjs` | 登录 shell 环境的一次性解析结果与 profile 目录的定位，每次启动的各步共用 | 读取登录 shell（`shell-env.mjs`） |
| `src/shell/startup-timing.mjs` | 一次启动的分步耗时，`startup.timing` 只报一次 | 决定记哪些事件 |
| `src/shell/messages.mjs` | 产品名与各失败码的指引文案 | 选哪条指引、在哪里显示 |
| `src/main.mjs` | 程序入口：引入真实的 `electron` 并调用装配 | 一切判断 |

**系统文件管理器右键菜单**：打包模式下，壳在 `whenReady` 后异步调用 `desktop-integration.mjs` 的 `ensureAsync()` 检查并幂等登记当前用户的右键菜单项，不阻塞首帧：Windows 写 `HKCU\Software\Classes\*\shell\HeluoWorkContextAction`、`Directory\shell\HeluoWorkContextAction` 与 `Directory\Background\shell\HeluoWorkContextAction`（空白处传 `"%V"`），标记命中时用 `reg.exe query` 核验键仍存在；macOS 在 `~/Library/Services/` 生成免签名的文件与文件夹 Quick Action（文件类型 `public.data`、独立 UUID、单引号转义应用路径）并执行 `pbs -update`，Linux 按桌面环境写麒麟 `~/.local/share/file-manager/actions/` 或 UOS `~/.local/share/deepin/dde-file-manager/oem-menuextensions/` 菜单文件；命令失败记日志且不写指纹标记，下次启动重试。菜单点击调起 `<exec> --heluo-action file|folder <path...>`：冷启动在取得单实例锁后入队并正常开窗，已运行时由 `second-instance` 解析入队并置前现有窗口。`context-action-controller.mjs` 先在短窗口（默认 300ms）内合并连续文件动作并去重（上限 16 路径），只在工作区页面已加载时投递，调用页面插件 `@heluo/forge-plugin-desktop-actions` 安装的 `window.__heluoDesktopAction`，按固定间隔有界重试，页面未接受则超时丢弃并记 `context-action.undelivered`；页面插件等工作区列表 `phase` 为 `ready` 后才接受动作，按列表把文件转为 `@相对路径` 或 `@绝对路径`，文件夹则直接建立工作区、复用现有工作区或在位于工作区内部时弹窗三选一；草稿经新会话的 `requestDraftInitialization` 写入并聚焦输入框，不自动发送。完整设计与未验项见[系统右键菜单详细设计](../../plugins/forge-plugin-desktop-actions.md)。

**工作区页面重启桥**：`workspaceDesktopBridgeScript()` 在主窗口内容视图加载非状态页后注入，为工作区页面冻结只读的 `window.heluoDesktop.restartWorkspace()`；此方法只把当前页面地址切到页内锚点 `#heluo-restart-host`，不暴露任意命令或文件系统能力。主进程只在主框架发生该页内导航、当前不在状态页、工作区已加载且地址仍属于已加载的受信工作区 origin 时受理，调用 `workspace-controller` 的 `restartWorkspaceHost()`：退出或更新交接中、首启重试中、更新操作或停止挂起中、已有重载在进行或宿主引用不在时拒绝；否则先有界等待本机工作台宿主进程退出，超时转既有失败恢复，成功后清除运行时引用并经既有启动重试在同一窗口重新拉起宿主，不改写 profile 清单、不重启 Electron 主进程，也不预置或清除凭据。工作区页面需由自身脚本承载桥调用；没有桌面壳时应以普通网页方式工作，不声明一键重启可用。

**窗口组成**：macOS 与 Windows 采用 `titleBarStyle: 'hidden'`：系统标题栏隐藏，窗口里没有壳自绘的标题栏或其他边框，`WebContentsView` 铺满整个客户区（`barHeight: 0`）。最小化、最大化（macOS 为缩放）与关闭是系统自己的按钮，直接叠在内容上。macOS 的红绿灯在左上（`trafficLightPosition: { x: 14, y: 14 }`）；Windows 以透明 `titleBarOverlay` 在右上显示三个按钮，高度 36。内容页加载完成后，壳以 `insertCSS` 把顶部设为拖拽区、交互控件放行，并让页面为原生按钮留出位置：macOS 的侧栏头部让出红绿灯下方，让出的空间与窗口顶边 12 像素整条都是拖拽区，不依赖页面是否有自己的顶栏；Windows 的顶栏自按钮起点起留空（见 §5「window-chrome」）。Linux 保留系统框架。窗口与内容视图采用系统浅深外观对应的背景色（浅色 `#F4F8FC`、暗色 `#090E1A`）和默认最小尺寸（`960×640`，以主显示器可用空间为上限），并随 `nativeTheme` 变化同步；Windows 同步 `titleBarOverlay` 的按钮配色 `#0E2A52` / `#F1F5F9`。窗口自身不加载任何页面；所有跨平台菜单入口（macOS 原生中文应用菜单、系统托盘与 Windows/Linux 无托盘「帮助」菜单）共享 `src/desktop-commands.mjs` 定义的统一命令模型，并由 `tray-controller.mjs` 的 `syncMenus` 与 `dispatchCommand` 统一刷新与分发。macOS 设置本地化中文应用菜单（「小原 Work」「文件」「编辑」「视图」「窗口」「帮助」），保留系统原生 `role` 项（服务、隐藏、复制/粘贴、最小化、前置窗口等），绝不暴露内部包名 `@heluo/forge-desktop`；无边框 Windows 窗口与有托盘的 Linux 窗口不设置窗口应用菜单栏。「设置…」经由工作台显式版本化契约 `window.__heluoDesktopCommand`（v1，由 `@heluo/forge-core-iam` 启动器在 `settings.launcher` 挂载期间注册并在卸载时清理）触发，调用前先做同源校验，工作台未就绪时禁用，契约不可用或失败时记 `menu.settings-open-failed` 并给出可观测对话框提示，不绕过导航与 IAM 校验。引导页（`brand/status.html`）显示小原 Work 主图标，缺图时保留产品名称、状态和操作。状态页、工作区与更新浮层均隔离执行，无 Node 与 `preload`。主进程经 `did-navigate-in-page` 核对状态页的本地文件与主框架后受理自愈操作。

**渲染进程异常自愈**：工作台的渲染进程在 `WebContentsView` 上，`render-process-gone`、`unresponsive` 与 `responsive` 均挂在该视图的 webContents 上；窗口自身的 webContents 从不加载页面，不能作为工作台卡顿的观察点。`clean-exit` 是正常结束（同源导航可能换进程），不计入崩溃；退出中的结束也不处理。`launch-failed` 与 `integrity-failure` 两类结束重载也不会恢复，不占用重试预算：首次结束即停在 `status.html`，错误码保留各自的 `RENDERER_LAUNCH_FAILED` 与 `RENDERER_INTEGRITY_FAILURE`，以便呈现对应因果的指引。其余结束按 60 秒滑动窗口计数：前两次自动重载页面，退避分别为 1 秒与 3 秒，重载只换页面，仍在运行的 `dsh` 服务与其中的任务不中断；第 3 次停在 `status.html`，错误码 `RENDERER_CRASH_LOOP`，主操作「重新加载工作台」经 `#heluo-reload-workspace` 受理。崩溃前的工作台地址（含当前路由与 launch token 的地址）只留在内存中作为重载目标，不进入日志；地址不属于受信 origin 时重载 origin 本身。重载前检查运行时的快照：服务已退出时先有界停止并清引用，再走既有的工作台启动重试，不向已退出的地址发请求。页面加载期间的渲染进程结束由同一恢复路径处理：Chromium 对加载的拒绝不会升级为致命启动失败，恢复路径先于加载失败裁定完成。更新操作进行中发生的结束先记为待恢复；更新流程结束而应用未退出时立即重载，更新停止工作台并重启时由更新流程接管。工作台持续无响应超过 15 秒时等待期照常计时：窗口在前台则记录 `renderer.unresponsive-timeout` 并弹出原生对话框，不在前台则保留到窗口重新获得焦点时提示。恢复响应清除等待；若提示打开期间页面恢复，两个选项都不再执行。挂起的渲染进程不会处理下一次导航，选择重载时先使其崩溃（`forcefullyCrashRenderer`），再由 `render-process-gone` 的恢复路径立即重载页面；服务仍不重启。若预期的结束在短等待内没有到达，回退为直接重载页面本身（记 `renderer.unresponsive-reload-timeout`），不再静默丢弃这次请求；回退重载被拒时重新布防无响应等待，页面不会永久卡在无提示状态。跨状态切换（状态页呈现、工作区进入）会清理上一页面遗留的过期提示、待执行重载与强制结束标记；崩溃地址（含 launch token）在非「重新加载工作台」状态页与窗口关闭时同样清除。状态页自身的渲染进程结束只重载一次状态页，避免状态页循环。`status.html` 带严格 CSP（`default-src 'none'; img-src 'self' file:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`）与 `prefers-reduced-motion` 适配，仍保持零 preload、零外链。图片显式放行 `file:`：页面经 `loadFile` 加载，吉祥物不能依赖 `'self'` 对 file 源的匹配细节；该策略不放开网络、脚本或表单。

**自动电脑操作实时预览降级**：Forge 不接入官方 Desktop 的 GPU 共享纹理链路：工作台是普通嵌入式 `dsh web`，没有 `dsh-desktop-host`、共享纹理接收端与纹理 preload，上游 `dsh-app-cast` 的预览在 Forge 上必然失败。企业底座停用 `@deepseek-ai/dsh-app-cast` 行（带 name 守卫）后，该插件不再向 `cuaPreviewPreference` 注册，Computer use 权限页不再出现「显示实时预览」开关。`ui-cua` 的用户配置、核心 CUA 的权限、应用授权、观察、截图与输入不受影响；共享的 `frame-forwarding` 与 `cua-animations` 行保持上游形态。详见[企业账号与模型组合包设计 §5.1.11](../../plugins/forge-enterprise.md#5111-应用投屏实时预览降级)。

## 5. 接口与配置

| 配置项 | 类型 | 默认值 | 必填 | 说明 |
|---|---|---|---|---|
| `bindHost` | string | `127.0.0.1` | 否 | 白名单只有这一个值；其他取值在装配前拒绝 |
| `profile` | string | `heluo-desktop` | 否 | 固定；壳独占的自定义 profile 名，不与上游预设的 `web`、官方 Desktop 的 `desktop` 同名 |
| `port` | 整数 | `30810` | 否 | 固定。窗口的本地存储按源隔离而源含端口，端口固定这些状态才跨启动保留。30810 在 IANA 未分配，低于 Linux 临时端口范围起点 32768，也不与上游 `dsh web` 的默认端口 3080 相同。代价是该端口被占用时壳启动失败（§8） |
| `startTimeoutMs` | 整数 | `60000` | 否 | 等待 launch URL 的上限 |
| `stopGraceMs` | 整数 | `5000` | 否 | 请求退出到强制终止的间隔 |
| `outputGraceMs` | 整数 | `1000` | 否 | 进程结束后，裁定启动失败前等待管道里剩余输出的上限 |
| `preferencesPath` | string | `userData/preferences.json` | 否 | 桌面原生偏好文件（schema 1，0600 原子写入）：`zoomFactor`、`openAtLogin`、`globalHotkeyEnabled` |
| `isPackaged` | boolean | `app.isPackaged` | 否 | 仅打包版在托盘显示「开机自动启动」「全局快捷键唤起」勾选项并注册登录项/全局热键 |
| `argv` | string[] | 进程参数 | 否 | 含 `--hidden` 时日常启动静默驻留托盘；首启、强制更新或启动失败仍显示窗口 |
| `allowDevTools` | boolean | `false` | 否 | 仅 `HELUO_DESKTOP_DEVTOOLS=1` 时在右键菜单追加「检查元素」 |

```js title="runtime：dsh 子进程的生命周期"
createRuntime({ spawn, findLaunchUrl, startTimeoutMs, stopGraceMs, outputGraceMs, onEvent })
// start() → Promise<{ href, origin }>   ready 时返回当前地址；starting 时返回同一个进行中的 Promise
// stop()  → Promise<void>               幂等；子进程确认退出后才完成
// snapshot() → { phase, origin, failure }
```

```js title="first-run：企业资产与首启"
locateEnterpriseAssets({ candidates })            // 第一个通过校验的员工包目录，否则抛 ASSETS_NOT_FOUND
locateEnterpriseAssetsAsync({ candidates, platform, concurrency = 4 })
                                                 // 同一判定；摘要按流读取并有界并发，主进程不被整包哈希占住
inspectEmployeePackageAsync(directory, { allowUnavailableXiaoyuan, concurrency = 4 })
                                                 // 与同步版本相同的结论与问题列表，供启动装配复用
firstRunNeeded({ markerPath, manifestDigest })    // 已完成且员工包未变时为 false
installerCapabilities(installer)                  // 安装器模块声明的能力（CAPABILITIES，旧版回退到回显行常量）
initializeProfile({ assets, installer, env, exec, pnpmStore, runtimePatch, onProgress }) // 按能力传参（--pnpm-from-host 为硬前提；支持 progress 时实时回传阶段名；同源安装器传 runtimePatch、heluo-desktop 声明 defer-toolchain）；非零结论抛 FIRST_RUN_FAILED
```

**首启未完成时的窗口语义（2026-11-25）**：需要首启或首启失败时，窗口先于运行时打开并加载壳自带的本地品牌引导页（`brand/status.html`，无 preload、无外链，页面文件不承载企业配置值；状态、错误码与安装器结论经查询串注入，页面只以文本显示）。`initializing` 状态同时显示流光进度指示、首次预期提示（超过 20 秒切换为耗时安抚提示）以及经 `window.__heluoSetSetupStage` 实时刷新的阶段文案（由壳的资产校验、安装器 `progress` 能力回调与工作台启动阶段依次驱动，严格限制为闭合枚举文案）。首启失败不退出应用：托盘菜单提供「重试企业配置」，重试复用同一安装器幂等续跑；成功后写入首启标记并转入正常启动（窗口改载 launch URL）。禁止以未打补丁的默认 profile 提前提供界面：官方登录旁路（O3）只有在企业补丁装载后才算关闭。

**小原AI助手装配**。Windows x64、macOS ARM64、Linux x86_64 和 Linux ARM64 共用同一套装配规则。首启时，若回滚证据完备且版本和摘要符合并批条件，小原AI助手归档与企业底座、研发套件、伴随包合并进同一轮离线 `dsh plugin add --offline --ignore-scripts` 安装并按门禁核验；并批失败时自动回退为先装企业底座再隔离重试小原AI助手。版本和摘要与已装制品一致时直接复用。首次安装和 Profile 重建保持关闭。同一 Profile 内的同名升级恢复原选择及其顺序，绑定和业务数据沿用现有目录。用户在 DSH「插件」页启停。

安装器在暂停插件或运行原生安装前把开关和顺序保存在 Profile 中。原插件仍登记在该 Profile 时，同包重试和换包重试均沿用保存的选择，装好且核验通过后恢复并清除记录。卸载后的安装采用首次安装的默认状态。当前插件开启且选择写入失败时，本次更新以 `XIAOYUAN_SELECTION_WRITE_FAILED` 停止，保留原选择。归档不可用或小原安装失败时，首启日志记录原因，暂停与目标底座版本不匹配的插件。工作台所需配置完成后照常写入首启标记，换用有效员工包时再次装配。

**等待 IAM**。受管底座与选定的套件通过本机核验后，如内嵌密钥预置前遇到 Discovery DNS、连接、超时、HTTP 429 或 5xx，安装器保留已核验的插件和回执，返回 `clientSecret: pending-discovery` 及诊断信息。桌面显示「安装完成，等待企业网络」，提供重试和一键诊断，并在后台按阶梯退避（10s / 15s / 20s / 30s）静默调用 `probeIam` 探活（不写失败诊断日志，不抢占用户手动诊断、重试或退出流程）；当网络/VPN 恢复且 Discovery 返回 `verdict === 'ok'` 时，自动停止轮询、记录 `first-run.iam-recovered` 并幂等续跑首启预置。重试复用同一 profile 的安装证据并续跑密钥预置。替换交付前撤销上一交付的首启完成标记。预置完成前保持新标记待写，不发布 CLI 登记或启动工作台。证书、配置、交付完整性与凭据写入失败仍按原门禁处理。

**首启失败时显示的明细**：卡住时在原窗口用简短中文说明原因和可执行的下一步。安装文件缺失或不匹配时，提示补齐或替换安装文件后在原窗口重试。登录服务暂不可用时提示连上公司网络或 VPN 后重试，其他登录服务错误可把诊断信息交给管理员。错误码、安装器原因与建议、日志路径收在「查看详细信息」，可按需复制给管理员。原因限 600 字，处理建议限 400 字。运行时输出与完整安装器结论保留在日志中（§6「日志」）。

```js title="pnpm-store：向载荷的 pnpm 问一次 store"
resolvePnpmStore({ nodeEntry, pnpmEntry, cwd, env }) // 以载荷 Node 运行 `pnpm store path`（cwd 为 profile 目录）；解析不出时返回 null
```

```js title="embedded-cli：dsh 的唯一入口"
packageManagerFor({ nodeEntry, pnpmEntry })   // { command: 载荷的 node, args: [载荷 pnpm 的 bin/pnpm.mjs], env: {} }
runEmbeddedCli({ dshEntry, nodeEntry, pnpmEntry }) // 先按 dshEntry 所在的归档装好物理路径层，再调用 dsh 导出的 runCli({ packageManager })；命令行参数原样，不改 dsh
```

壳需要 dsh 的每个场合（启动 `heluo-desktop` profile、安装器走 dsh 的命令）都启动这一个入口。dsh 的每次包操作因此都由载荷自己的 Node 运行载荷自己的 pnpm，员工机器上有没有 Node 或 pnpm 都不影响插件安装；应用里不再有第二份 pnpm，包操作与载荷内的 agent 工具共用同一份制品与同一个解释器。`dshEntry` 位于应用归档之内（`layout.mjs` 的 `APP_ARCHIVE_PARTS` 与 `DSH_ENTRY_PARTS`）；载荷的 Node 与 pnpm 在归档之外原样随包。

```js title="physical-paths：交给操作系统的路径"
archiveRootOf(path)                     // 路径落在哪个应用归档里；不在归档内为 null
installPhysicalPaths({ archiveRoot })   // spawn、spawnSync、execFile、execFileSync 收到的归档路径，解包副本在盘上时换成副本；调用的其余部分保持原义（execFile 的回调、promisify 的返回）
```

Electron 对从归档加载的进程只放行三种用法：读归档、按归档路径 `execFile` 一个已解包的程序、按归档路径加载已解包的原生库；`spawn` 同一个程序报 `ENOTDIR`，被拉起的进程自己也打不开归档里的路径。物理路径层按一条规则补上这一半：凡是落在应用归档里、而它的解包副本在盘上的路径，交给操作系统时换成副本。规则覆盖程序的路径、字符串参数、环境变量的值与工作目录；副本对读得了归档的进程和读不了的进程一样可用，所以替换不会让任何调用变差，只在归档里而没有副本的路径原样保留、由调用方自己报错。

这一层不处理交给 shell 的命令行（`exec`：分不清哪一段是路径），也不处理原生库按运行时自算的路径去读文件；一个值只有整体是归档内的路径才会被替换，`PATH` 这类列表里的某一段原样保留。已知引擎在上游 0.2.2-rc.5 里自行把路径换到解包副本（Office 引擎包经 `dsh-office-kit`、ripgrep、node-pty 的 helper、Computer Use 助手），所以这一层是为不自行处理的调用兜底，不是它们的前提。内置模块的具名导出在导入方链接时绑定到当时的函数，因此这一层必须在任何 dsh 模块链接之前装好，并经 `syncBuiltinESMExports()` 同步。

```js title="primary-runtime：内置运行时的位置"
primaryRuntimeVariable(resources)   // { DSH_PRIMARY_RUNTIME: <resources>/primary-runtime }
                                     // 清单缺失、不可读或目标与本机不符时抛 EMBEDDED_RUNTIME_MISSING
```

内置运行时是上游为同一 dsh 版本锁定的载荷，布局为 `primary-runtime/runtime.json` 与 `dependencies/{node,pnpm,python}`。壳不读载荷内部，也不在载荷里拼任何路径：它只在子进程环境里写出上表的变量，上游的 `load_workspace_dependencies` 工具与 Office 技能的配置行按这个变量生效。上游自己只把这两行对名为 `desktop` 的 profile 打开；`@heluo/forge-enterprise-bundle` 的补丁层按 id 覆盖它们，去掉 profile 名这一条限制，其余语义不变。没有这个变量时工具行保持停用、Office 技能指向用户自己的 Python，所以 `web` profile 保持上游行为。

上游工具的 `root` 配置按平台取值（`packages/forge-enterprise-bundle/cordis.patch.yml`）：Windows 不设，首次被调用时在壳交出的位置上原地使用载荷，不复制——按用户安装的目录用户可写，首次调用也就不必把整个载荷再写一遍；macOS 与 Linux 设为 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime`，首次被调用时复制过去并复用到 `runtime.json` 变化，因为 `.app` 包与 deb 的安装目录不该被运行中的解释器写入。这一行由企业补丁层交付，壳不参与。载荷的 pnpm 只解包这一份：agent 的工具行与 dsh 的每次包操作运行的都是它，壳不再另带一份。

插件自带的 CLI 不经这个入口：安装器写入密钥（IAM 客户端密钥的 set、replace、空目录诊断，以及员工包交付的其余密钥经内部入口 `--deliver-secret` / 多条时 `--deliver-secrets`）直接运行已安装插件的 `@heluo/forge-core-iam/bin/heluo-forge.mjs`。壳为此另给安装器一个脚本执行器（`embeddedScriptExec`）：以同一应用二进制为 Node 运行该脚本，前面什么都不加——dsh 的入口会把这个脚本的路径读成 profile 名。执行器只放行 profile 目录内路径归一的普通文件，profile 之外、目录与链接一律拒绝；安装器只由桌面壳调用；未传入该执行器时，它以当前 Node 运行同一脚本。

```js title="navigation：窗口边界"
classifyTarget(url, { origin })  // 'load'（本机服务同源）| 'external'（无凭据 http/https 或通过严格白名单校验的 mailto:，分别交系统浏览器或系统邮件客户端）| 'block'
permissionAllowed(permission, details, isTrustedPage) // 仅接受通过调用方校验的主框架剪贴板写入
displayCaptureAllowed(permission, details, isTrustedPage) // 仅接受通过调用方校验的主框架屏幕采集（`media` 且 `mediaTypes` 为空）
parseShellPageUrl(rawUrl, pagePath) // 页内导航地址是否就是壳自带的那个页面文件；不是则为 null
```

```js title="preferences 与 native-ux：桌面原生交互"
createPreferencesStore({ path, onError })        // { load(), save(preferences) }；缺失/损坏/越界回退默认值并报告受控错误码
buildContextMenuTemplate(params, { classifyTarget, origin, allowDevTools, onOpenExternal, onCopyLink, onInspectElement })
nextZoomFactor(current, 'in' | 'out' | 'reset')  // 步进 0.1，裁剪到 [0.8, 1.5]，重置为 1
matchZoomShortcut(input, platform)               // 'in' | 'out' | 'reset' | null；Alt/Option 组合留给更新浮层
loginItemSettings(openAtLogin)                   // { openAtLogin, openAsHidden: true, args: ['--hidden'] }
linuxAutostartPath({ env, home })                // $XDG_CONFIG_HOME/autostart/heluo-forge-enterprise.desktop（未设置或非绝对路径回退 ~/.config）
linuxAutostartEntry({ execPath, displayName })   // XDG 自启条目，Exec 带 --hidden
```

工作台内容视图的右键菜单仅在可信工作台页面生效，编辑区各项按 `params.editFlags` 控制启用状态，外链打开走与普通导航一致的 `classifyTarget` 与脱敏日志路径；状态页、更新浮层与 IAM 认证窗口不挂载该菜单。缩放只作用于工作台内容视图，工作台页面加载后恢复持久化倍率，切回状态页时视图重置为 100% 而不改写用户偏好。托盘菜单在打包版增加「开机自动启动」（默认开启）与「全局快捷键唤起」（默认关闭）勾选项，勾选状态来自偏好文件，设置失败时回滚并提示。

```js title="shell-env：登录 shell 的环境"
loginShellArgs({ platform, shell })               // 交互式登录 shell 的 `env -0`；Windows 为 null
readLoginEnvironment({ env, platform, ask })      // 登录 shell 报告的环境；没有答案时为空对象
shellOverrides(guiEnv, loginEnv)                // 登录 shell 相对图形进程环境新增或改写的变量
createLoginEnvironment({ env, platform, ask, cachePath, keyPath, ttlMs, now, useCache })
  .resolve()            // → { layer, source }，source 为 'cache' | 'live' | 'fallback'；Windows 为 null
  .refresh({ signal })  // → layer | null，重新询问并把答案留给下一次启动
childEnvironment(guiEnv, loginEnv, { prepend })   // 子进程环境：图形进程环境叠加登录 shell 的环境或差量，PATH 最前是应用目录
```

登录 shell 报告的是「图形进程环境 ⊕ 启动文件」，所以留存的只是差量：启动文件没有改动的变量不留存，每次启动都取图形进程当时的环境。下一次启动不会得到上一次启动时带进来的值（例如某次验证用的 `DSH_HOME`）。留存与失效规则见 §6「登录 shell 环境缓存」。

普通页面导航按上表处理。工作台就绪后，以新窗口方式打开的同源链接复用当前工作台内容视图及其会话，保留目标路径、查询参数和片段。跨源 HTTP(S) 链接交给系统浏览器。工作台停机或安装更新期间拒绝同源新窗口导航。同源表单提交维持拦截。跨源服务端重定向及工作区直接请求的 OIDC 授权地址由壳拦截。同源链接加载出错时，日志仅记录可用的错误码。


### 窗口外观与主窗口几何

```js title="window-chrome：窗口外观与内嵌控制区"
windowChrome({ platform, dark })                        // { frameless, barHeight, controls, hideSystemButtons, window }；无边框平台的 barHeight 为 0
titleBarOverlayOptions({ dark })                        // Windows 透明覆盖层的按钮配色与高度
contentBounds({ width, height, barHeight, fullscreen })  // 内容视图的区域：铺满客户区
chromeInjectionCss({ platform })                        // 注入内容视图的样式：顶部拖拽区、交互控件放行、原生按钮避让（macOS 侧栏上方与窗口顶边、Windows 顶栏右侧）
```

macOS 的原生红绿灯位于 `trafficLightPosition: { x: 14, y: 14 }`。内容页加载完成后，壳通过 `insertCSS` 设置顶部拖拽区与交互控件放行，并让页面为原生按钮留出位置。原生按钮由系统绘制在页面之上，落在其下的控件点不到，所以避让是页面的职责：

- macOS：`[data-slot="sidebar"]` 的第一个子元素加 38 像素上内边距，侧栏头部位于红绿灯下方；`[data-window-drag]` 为拖拽区。另注入两条不参与页面布局的拖拽带：`html::before` 是窗口顶边整条 12 像素，不依赖页面里的任何元素，没有 `header` 的页面靠它；`body::before` 覆盖侧栏让出的 38 像素，宽度经 CSS 锚点定位取自侧栏的第一个子元素，侧栏折叠时随之变窄，该元素没有盒子时宽度为 0、拖拽带为空。两条拖拽带在文档顺序上先于页面内容，其中的交互控件保留自己的 `no-drag`，单击仍到达页面。拖拽区内的点击只有系统看得到：双击由系统按「连按窗口标题栏」的设置执行，默认缩放，再次双击还原；全屏下双击不动作。
- Windows：`header`、`[role="banner"]`、类名含 `topbar` 或 `titlebar` 的元素加右内边距，取 `max(144px, 100vw - env(titlebar-area-x))`——自按钮起点留空，读不到起点时取 144 像素，并以 144 像素为下限，按钮加宽或不贴右边时留空随之变宽。

Linux 的标题栏由系统提供，不注入避让样式。关窗与退出见 §7。

**主窗口几何记录**。主窗口正常态的 `x`、`y`、`width`、`height` 与 `maximized` 写入 `userData/window-state.json`（schema 1，临时文件原子替换，0600），最小化与全屏几何不记录；壳可用 `windowStatePath` 覆盖记录路径，默认取 `userData/window-state.json`。启动时将保存矩形与当前各显示器工作区逐一校验（交集至少 `min(200,width) × min(120,height)`，且顶边落在可拖拽范围），在命中显示器中按最大交集选定并收敛尺寸，结果不依赖 `getAllDisplays()` 返回顺序；无命中时回退主显示器工作区居中并保留原尺寸偏好。启动解析、裁剪或回退得到的几何不写回记录；仅用户真实移动、缩放（300ms 防抖）与最大化/还原状态变化（立即刷盘）才更新，切换最大化只更新标记并保留已有正常态几何（无记录时以启动解析结果为基准）。Windows 与 macOS 保存坐标；Linux 仅恢复尺寸与最大化，位置由窗口管理器决定。显示器移除或工作区变化导致窗口不可见且不在最大化、最小化、全屏时，归位主显示器工作区居中并应用最小宽高约束；最小化窗口不按 Windows 占位几何归位或落盘。读取缺失静默按无偏好处理；读取失败、内容损坏与写入失败分别以 `WINDOW_STATE_UNREADABLE`、`WINDOW_STATE_INVALID`、`WINDOW_STATE_UNWRITABLE` 记 `window.state-error` 警告，不阻塞启动。

```js title="window-state：主窗口几何记录"
parseWindowState(text)                                    // schema 1 完整记录；否则 null
resolveInitialBounds({ saved, displays, primaryDisplay, minWidth, minHeight })
createWindowStateStore({ path, onError })                 // load() → 记录或 null；save(state) → boolean
```
