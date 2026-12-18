# 河洛桌面壳详细设计

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025 |
| 文档名称 | 河洛桌面壳详细设计 |
| 版本 | V0.7.16 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-18 |
| 门禁 | G2 |
| 模块状态 | 可用（设计阶段；实现与验证见设计索引 §2.2） |

> 编制依据：实施计划 [CORP-DSH-PLAN-026 §4.3](../../plans/2026-11-19-desktop-bundle-packaging.md#43-p2-壳工程核心实现与-windows-x64-打包g2)。已核验（2026-11-23 及 2026-11-26 离线包核验 `@deepseek-ai/dsh` 0.2.2-rc.5）：`lib/bin.js` 导出 `runCli({ packageManager })`、`@deepseek-ai/dsh-web-app` 的 `--host`/`--port`/`--no-open` 与 stdout `dsh web: <认证地址>` 行、`node-addon-require-builtin-darwin-arm64@0.1.10` 的 Electron 指纹白名单含 `44.7.0`（`{43.0.0, 44.0.0, 44.7.0, 44.11.5, 45.0.0-alpha.6}`）；以及仓库安装器 `scripts/init-enterprise-plugin.mjs`、私版 tgz 经 `dsh.bundle.patch` 随包携带配置的装载方式。本机 macOS 开发构建已证实 Electron 44.7.0 自承载启动内嵌 dsh、随包 pnpm 安装企业插件及内嵌 Node 下 `node:sqlite` 凭据写入。未核验：Windows 与 Linux 自承载及 `node:sqlite` 实机表现、独占 profile `heluo-desktop` 与固定端口的真机表现、三平台实机安装与打包链。按项目负责人 2026-11-23 的决定，本模块的实现先于计划 P0 探针进行，上述未核验项以计划 P0 探针结论为准。按项目负责人 2026-11-24 的决定，本目录先建立 `package.json` 并标「状态：可用」，Electron 跨平台运行与打包链的验证后置；「可用」指模块、用例与清单已具备，不表示可分发。内置运行时部分以 2026-11-26 在同一锁定版上的本机实测为依据（上游 `web` profile 补丁层里的相关两行、已发布包导出的载荷布局函数、Electron 44.7.0 Node 模式下的到达性），记录见 [验证记录](../verification/desktop-primary-runtime.md)。按项目负责人 2026-11-26 的决定，壳不再与终端 CLI 共用 `web` profile，改为独占 `heluo-desktop` profile 并监听固定端口 30810，终端 `dsh web` 是否带企业插件由员工包内的启动器决定。端口固定的原因是窗口的本地存储按源隔离而源含端口：端口交由系统分配时，草稿、快捷键等状态每次启动都会重置。profile 归属依据上游 `apps/desktop`（`dsh-v0.2.2-rc.5`）的规则：Electron 应用独占 `$DSH_HOME/profiles/desktop`，与 CLI 只共享 `$DSH_HOME` 下的产品数据，不共享可执行包、插件激活、锁文件与 `node_modules`。安装包的装载布局以 2026-11-27 在同一锁定版上的本机实测为依据（macOS arm64：`--dir` 构建、构建期对归档的逐文件核对，以及以打出来的应用包为准的运行层核对，含原生库加载、ripgrep、pty 与 Office 引擎的真实转换），记录见 §10；Windows 与 Linux 上的构建、安装与运行未验，见 §12。
>
> 关联文档：[总体架构](../../architecture/platform-architecture.md)、[需求基线](../../requirements/requirements-baseline.md)、[设计索引](../README.md)、[公版插件、企业私有包与官方 DSH 集成方案](../../architecture/public-enterprise-bundle.md)、[工程开发与发布约定](../../engineering/development-conventions.md)、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)。

## 1. 结论

桌面壳是自有的 Electron 应用。主窗口加载本机 `dsh --profile heluo-desktop`，应用在系统支持时驻留托盘。在 profile 上，壳只创建、安装、启动并读写 `heluo-desktop`：profile 设置和企业 IAM 授权独立保存，DSH 工作会话保存在 `$DSH_HOME` 顶层。其他 profile 不读不写。壳调用官方 DSH 运行时，管理 dsh 子进程、窗口导航与权限、首启资产装载、企业登录、退出、窗口外观及应用内更新，并把做过的事按时间写进应用数据目录下的事件日志。判断逻辑位于可离线测试的模块，装配层通过注入 Electron 接口接受测试。

应用随包携带上游的内置运行时：独立 Node.js、pnpm、CPython 与 Office 创作库组成的一份可搬迁载荷。壳对它只做一件事——把它的位置交给 `heluo-desktop` profile；读取、安装与运行都由上游自己的工具完成，企业底座的补丁层只是让上游 `web` 模板里的那两行对这个 profile 生效。

安装包里，内嵌运行时整棵收在应用归档 `app.asar` 一个文件里，安装器不再为它的三万多个文件逐个落盘。归档里只有运行需要的闭包：暂存只留目标的一个 Office 引擎，并把一方包各自嵌着的同版本依赖合并为一份；第三方包的开发用件不进归档。留在归档外的只有两类：运行时交给操作系统的东西（原生库、可执行程序、原生进程要读的目录），以 `app.asar.unpacked` 的名义按原相对路径解包在归档旁；以及不参与壳自身运行的内置运行时、品牌资产、员工包与随包 Pulsar SDK，按暂存时的样子随包。构建在打包之后把归档与暂存树逐文件核对；还要求新版首启核验器及工作台门禁补丁为归档内的常规文件，逐字节匹配源码。校验失败即停止构建。许可与声明文件不随包：暂存阶段按文件名从闭包与内置运行时里删除，这是项目负责人的裁决，再分发许可对保留许可文本的要求因此未满足（见 §12）；随包 Pulsar SDK 的原作者许可与声明文件除外，按 SDK 整包原样保留。Windows 的载荷把标准库的纯 Python 打成一个归档，并在桌面壳交出的位置上被使用，不复制到 Harness home。

进入可分发状态仍须完成计划 P0 与 P2–P4 的跨平台验证：Windows 与 Linux 自承载及凭据存储、内置运行时在 Windows 与 Linux 上的载荷构建与运行、独占 profile `heluo-desktop` 与固定端口的真机表现、第三方组件再分发许可书面结论与三平台安装包验收。在此之前已接入的 CI 构建产物仅作内部构建验证，不可对外分发。

## 2. 目标与非目标

**目标**

- 自有壳以「小原 Work」呈现窗口、托盘和启动状态，内嵌锁定版 dsh 运行时。
- 壳只读写 `heluo-desktop` profile：profile 设置和企业 IAM 授权独立保存，DSH 工作会话保存在 `$DSH_HOME` 顶层。
- web 服务只绑定 `127.0.0.1` 的固定端口 30810，窗口的源跨启动不变。工作区只加载本机服务，企业认证在壳控制的独立视图完成。
- 首启校验并装载工作台所需的企业资产。可选小原AI助手的安装结果独立记录。
- 随包携带内置运行时并交出其位置：员工机器上没有 Node.js 或 Python 时，Office 创作技能与工作区依赖查询照常可用。
- 内嵌运行时以一个归档文件随包：安装器逐文件写入的数量不随运行时闭包的文件数增长，只与必须落盘的那部分有关。
- 关窗只是收起窗口，运行中任务继续执行。退出只从明确要求它的入口发生（托盘「退出」、系统的退出命令、更新交接），先停本机服务再离开，不再确认。
- 从随包配置的企业更新源检查、下载并校验桌面更新。普通更新从工作台右上角处理，强制更新在启动工作台前处理。交接动作按平台和安装形态显示，见 §11.1。
- macOS 与 Windows 使用无边框窗口：系统标题栏隐藏，最小化、最大化（macOS 为缩放）与关闭是系统的原生按钮，叠在内容上，页面为它们留出位置。macOS 上窗口顶边整条与侧栏为红绿灯让出的空间都是拖拽区，系统的双击在此缩放窗口，再次双击还原。Linux 使用系统窗口框架。macOS 提供以「小原 Work」命名的本地化原生中文应用菜单；Windows 与 Linux 有托盘时不挂窗口应用菜单栏，通过托盘提供包含「设置…」「关于 小原 Work」在内的对等入口；无托盘时通过窗口「帮助」菜单兜底恢复、日志与关于入口。
- 工作台提供本地化中文右键菜单（编辑操作、选区复制、经 `classifyTarget` 校验的外链打开与复制；生产构建不暴露开发者入口）与视图缩放（`Cmd/Ctrl +`/`-`/`0`，范围 `[0.8, 1.5]`，偏好跨重启保留且不影响 IAM 认证窗口、状态页与更新浮层）。
- 打包版默认注册开机自启（`--hidden` 静默启动驻留托盘，首启、强制更新或启动失败仍显示窗口），托盘可关闭；全局唤起热键默认关闭，托盘可开启（`CommandOrControl+Shift+X`），注册冲突时温和降级，退出时注销。
- 壳把启动、首启、本机服务的阶段、页面加载、更新、企业登录结果、页面报错与退出按时间写进应用数据目录下的事件日志，按天分文件、限期保留、单日体积有界。状态页所指的首启日志保持不变（§6）。
- 托盘首行展示版本号与运行状态，图标提示随关键状态同步。

**非目标**

- 不修改 DSH 源码或官方 `apps/desktop`，不重打包官方客户端。
- 不签名、不公证。
- 企业底座、研发套件与 IAM 凭据由仓库安装器装配。底座核验成功后，壳使用内嵌 DSH 离线安装首启附带插件，工作台所需配置完成后写入首启标记。四端交付登记的 `@heluo/forge-plugin-xiaoyuan` 在适用网络随首启装入 `heluo-desktop`，首次安装保持关闭。
- 不向 `heluo-desktop` profile 写入 `cordis.patch.yml` 或企业 npm 源 / 索引 preset。是否需要，待计划 P0 第 6 项结论后确定（见 §12）。
- 不安装、不改动、不清理 `heluo-desktop` 之外的 profile。产品只以桌面应用发布（[ADR-38](../../architecture/platform-architecture.md#14-架构决策记录)）；本机 Web 版退役前留在机器上的 `web` profile 及其命令行登记不在壳的范围内。

## 3. 需求与依赖

| 需求/验收 | 关系 | 说明 |
|---|---|---|
| 需求基线 N5（仅回环监听） | 支撑 | 绑定地址与导航策略都只放行 `127.0.0.1` |
| 需求基线 S9 / N2（凭据边界） | 支撑 | 沿用 forge-credentials-keychain，壳不新增凭据存储 |
| 计划 G2（首启企业配置、托盘与退出） | 支撑 | §7 |

| 依赖 | 类型 | 版本约束 | 缺失时的行为 |
|---|---|---|---|
| Electron | 运行时 | 精确 `44.11.5`：内置 Node 24.22.3 满足仓库 `>=24.22.3` 的运行时下限；处于 dsh 原生加载器（node-addon-require-builtin@0.1.10）的 Electron 指纹白名单（43.0.0、44.0.0、44.7.0、44.11.5、45.0.0-alpha.6），白名单外版本在宿主启动准备阶段失败；浮动解析会被包体检查拒绝 | 壳不启动；版本断言是包体检查的一部分 |
| `@deepseek-ai/dsh` | 内嵌运行时 | [.dsh-version](../../../.dsh-version) 锁定版，npm 制品字节原样并校验 SHA-256 | 缺失或摘要不符时拒绝启动 |
| pnpm | 载荷内工具 | 内置运行时载荷里的 pnpm，与根 `package.json` 的 `packageManager` 同版（现 `11.28.5`）；npm 制品按 `runtime-lock.json` 核验字节与 SHA-256 后随载荷解包到 `primary-runtime/dependencies/pnpm/`，壳不再另解包一份 `resources/pnpm` | 暂存拒绝；运行时缺失则壳拒绝启动 |
| 员工包企业资产 | 随包目录 | `enterprise-plugin/`（私版 tgz、`private-release.json`）、可选的 `secrets/`（密钥清单与加密的密钥文件；旧包是 `enterprise-plugin/` 内客户端密钥的两个文件）、员工清单登记的附带插件、`installer/` | 首启失败，不进入工作区 |
| 安装器 `scripts/init-enterprise-plugin.mjs` | 随包脚本 | 员工包 `installer/` 内的那一份，经摘要清单校验；须声明壳探测的能力（`CAPABILITIES` 导出，或旧版安装器的回显行常量） | 首启失败（`INSTALLER_CAPABILITY_MISSING`） |
| 内置运行时 | 随包载荷 | 上游为同一 dsh 版本锁定的 primary runtime，钉在 `primary-runtime-lock.json`：Node.js 与 `.node-version` 同版（现 `24.22.3`）、CPython 3.12.14、pnpm 与 `runtime-lock.json` 的同一制品，每个归档核对 SHA-256；Windows 目标不带解释器的 Tcl/Tk、tkinter、IDLE、turtle 演示、lib2to3、头文件与导入库 | 缺失、清单不可读或不是为本机构建时壳拒绝启动 |
| 企业 npm 源 / 索引 preset、profile 级补丁层 | 企业资产 | 尚未定义 | 不写入；见 §12 |

### 3.1 自动电脑操作平台准入

官方《自动电脑操作》只支持 macOS 14 及以上版本与 Windows 11 x64，不支持 WSL。Forge 不自建 CUA provider；企业底座在 [cordis.patch.yml](../../../packages/forge-enterprise-bundle/cordis.patch.yml) 的 `ui-cua` 行按以下矩阵停用入口，未列出的环境不显示「自动电脑操作」开关，也不加载 CUA 工具，其他桌面能力不变。

| 环境 | CUA | 企业底座的入口 |
|---|---|---|
| macOS 14+（arm64、x64） | 支持 | 保留开关 |
| Windows 11 x64 | 支持 | 保留开关 |
| macOS 13 及以下 | 不支持 | `ui-cua` 行停用，入口隐藏 |
| Windows 10、Windows ARM64 | 不支持 | `ui-cua` 行停用，入口隐藏 |
| 银河麒麟等 Linux 终端、WSL | 不支持 | `ui-cua` 行停用，入口隐藏 |

判据在 Loader 挂载该行时求值：`process.platform` 为 `darwin` 时 Darwin 主版本 ≥ 23（macOS 14 起）；为 `win32` 时 `process.arch === 'x64'` 且 NT build ≥ 22000（Windows 11 起）；其他平台停用。`ui-cua` 的 `name` 守卫限定为 `@deepseek-ai/dsh-cua`，不覆盖用户配置；`cua.patch.yml` 原有的按平台停用 provider 行保留。

验收状态见 §10：macOS arm64 已完成核心 CUA 实机；Windows 11 x64、macOS 13、Windows 10、Windows ARM64 与银河麒麟的界面表现未实机验收，当前证据限于配置求值与单测。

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
| `src/navigation.mjs` | 窗口对目标地址的处置判定与权限请求判定 | 窗口操作 |
| `src/shell-env.mjs` | 登录 shell 环境解析、合并与子进程环境净化；登录 shell 相对图形进程环境的差量，及其加密留存 | 启动 shell（由调用方注入） |
| `src/process.mjs` | 一次性子命令的执行与超时；交给安装器的两个执行器 | 命令内容 |
| `src/embedded-cli.mjs` | dsh 的唯一入口：以 Node 运行，把载荷的 Node 与 pnpm 作为包管理器交给 dsh 的命令行；dsh 自归档加载时，先装好物理路径层与 Windows Office 引擎按需解压钩子再链接 dsh | 窗口、托盘与首启判断 |
| `src/physical-paths.mjs` | dsh 进程里，把交给操作系统的归档路径换成归档旁的解包副本 | 决定哪些文件解包（构建规则的职责）；读取归档内容 |
| `src/office-engine.mjs` | Windows 单文件 Office 引擎归档打包与首次使用按需解压：校验 SHA-256 与磁盘空间，跨进程加锁原子解压至非漫游缓存 `%LOCALAPPDATA%\heluo-forge\office-engine\`，版本与摘要不变时跨升级复用并清理旧槽位 | 修改上游 DSH；非 Windows 目标的引擎布局 |
| `src/primary-runtime.mjs` | 校验随包的内置运行时，给出交给子进程的环境变量 | 读取载荷内容；安装或运行其中的解释器 |
| `src/pnpm-store.mjs` | 当 `profiles/heluo-desktop/node_modules/.modules.yaml` 已存在时，向载荷的 pnpm 问一次它为本机的 profile 解析出的 store 目录，交给首启；尚无 `.modules.yaml` 时跳过探测 | 比对 store（安装器的职责）；修复（安装器的职责） |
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
| `src/shell.mjs` | 装配根：单实例锁、应用事件的接线与启动编排；企业登录与受信打开按需加载并各共用一个实例，登录会话池按员工包设置建立；把共享依赖（Electron 接口、状态、日志、登录服务、环境、耗时记录、员工包校验器）交给 `src/shell/` 下的控制器，并让它们经 `bridge` 彼此可达 | 写入状态、业务判断；会话池本身的建立与释放（`iam-session.mjs`） |
| `src/shell/asset-verifier.mjs` | 一次启动的员工包校验：按清单摘要识别当前包，单飞复用同一次异步校验，缓存其可选展示与传输策略设置；重置或强制刷新时丢弃已有答案 | 完整性判定（`first-run.mjs`）；安装与首启 |
| `src/shell/context.mjs` | 壳的状态容器：按唯一写入者分组的初始值 | 任何判定；状态的改写（各控制器只写自己的一组） |
| `src/shell/lifecycle-controller.mjs` | 退出与致命失败：`quit`（先等首启安装、没人读的 profile 核对与命令行修复，中止并有界等待后台工具链对账，最后停 `heluo-desktop` 的本机服务）、`report`、更新交接后的退出；`quitting` 的唯一写入者 | 状态页内的失败呈现、更新策略 |
| `src/shell/context-action-controller.mjs` | 系统菜单动作队列：受理冷启动、`second-instance` 解析出的动作，短窗口合并连续文件动作为单个去重请求（上限 16 路径）并按路径去重入队；工作区页面加载并就绪后经 `webContents.executeJavaScript` 调用页面 `window.__heluoDesktopAction` 有界重试投递，超时丢弃并记日志，不记路径 | 动作的工作区匹配、弹窗与草稿写入（由页面客户端插件执行） |
| `src/shell/first-run-controller.mjs` | 首启与停住后的恢复：员工包校验与安装（在安装器源码与内置副本逐字节一致时传入 `runtimePatch` 并复用其通过门禁的核验结果）、首启标记、命令行工具及研发工具链的后台对账/修复、重试首启、重试工作台与重置桌面配置 | 安装细节（委托安装器）；工作台进程 |
| `src/shell/workspace-controller.mjs` | 工作台的启动与停止：profile 核对（每次启动一份，与更新答案并行，或复用随包同源安装器带 `runtimePatch` 产出的通过结果）、运行时的创建、停止与有界等待、启动失败后的原地重试、首个工作台页面的加载，以及渲染进程结束后在存活服务上重载页面或重启已退出的服务；受信工作区页面的宿主重启请求先有界停止存活的本机宿主，再原地重试启动并保留窗口 | 更新策略、首启；请求来源与页面注入（窗口控制器）；重启文案与失败状态 |
| `src/shell/window-controller.mjs` | 主窗口与内容视图：开窗、状态页与失败呈现、自愈信号的受理、导航、外链与权限处理器、尺寸与全屏跟随、焦点、更新浮层的快捷键入口，以及渲染进程结束与无响应的处置；工作区页面加载后注入受限桌面重启桥 | 更新策略；凭据；宿主进程停止与重启（工作台控制器）；重启失败呈现 |
| `src/desktop-commands.mjs` | 桌面端统一命令模型（无 Electron 依赖）：单一事实源声明应用/托盘/帮助菜单命令、显隐与启用谓词、版本号规范化格式化、各界面变更修订键（revision key）及显式版本化工作台设置契约脚本（`window.__heluoDesktopCommand` v1） | 菜单渲染、窗口操作与状态写入 |
| `src/shell/application-menu.mjs` | macOS 原生中文应用菜单薄适配层：消费 `desktop-commands.mjs` 的解析结果、保留系统原生 `role` 项，按修订键缓存重建并将点击统一转交 `dispatchCommand` | 命令状态判定、业务执行与窗口操作 |
| `src/shell/tray-controller.mjs` | 统一菜单与托盘控制器：提供单一状态刷新入口（`syncMenus` / `refreshTray`）与统一命令分发器（`dispatchCommand`，含实时二次校验、同步/异步异常捕获与受控日志），按修订键增量更新托盘、macOS 应用菜单及 Windows/Linux 无托盘「帮助」菜单 | 更新判定、窗口内容 |
| `src/shell/update-controller.mjs` | 更新的状态机：更新器解析、开窗时预取并被工作台启动消费的检查、周期与手动检查、下载（进度报告的转达、取消）与重试、右上角提示、强制更新的状态页与安装交接 | 清单与制品校验（`updater.mjs`）；提示与延后的记录（`update-notice-state.mjs`） |
| `src/shell/environment.mjs` | 登录 shell 环境的一次性解析结果与 profile 目录的定位，每次启动的各步共用 | 读取登录 shell（`shell-env.mjs`） |
| `src/shell/startup-timing.mjs` | 一次启动的分步耗时，`startup.timing` 只报一次 | 决定记哪些事件 |
| `src/shell/messages.mjs` | 产品名与各失败码的指引文案 | 选哪条指引、在哪里显示 |
| `src/main.mjs` | 程序入口：引入真实的 `electron` 并调用装配 | 一切判断 |

**系统文件管理器右键菜单**：打包模式下，壳在 `whenReady` 后异步调用 `desktop-integration.mjs` 的 `ensureAsync()` 检查并幂等登记当前用户的右键菜单项，不阻塞首帧：Windows 写 `HKCU\Software\Classes\*\shell\HeluoWorkContextAction`、`Directory\shell\HeluoWorkContextAction` 与 `Directory\Background\shell\HeluoWorkContextAction`（空白处传 `"%V"`），标记命中时用 `reg.exe query` 核验键仍存在；macOS 在 `~/Library/Services/` 生成免签名的文件与文件夹 Quick Action（文件类型 `public.data`、独立 UUID、单引号转义应用路径）并执行 `pbs -update`，Linux 按桌面环境写麒麟 `~/.local/share/file-manager/actions/` 或 UOS `~/.local/share/deepin/dde-file-manager/oem-menuextensions/` 菜单文件；命令失败记日志且不写指纹标记，下次启动重试。菜单点击调起 `<exec> --heluo-action file|folder <path...>`：冷启动在取得单实例锁后入队并正常开窗，已运行时由 `second-instance` 解析入队并置前现有窗口。`context-action-controller.mjs` 先在短窗口（默认 300ms）内合并连续文件动作并去重（上限 16 路径），只在工作区页面已加载时投递，调用页面插件 `@heluo/forge-plugin-desktop-actions` 安装的 `window.__heluoDesktopAction`，按固定间隔有界重试，页面未接受则超时丢弃并记 `context-action.undelivered`；页面插件等工作区列表 `phase` 为 `ready` 后才接受动作，按列表把文件转为 `@相对路径` 或 `@绝对路径`，文件夹则直接建立工作区、复用现有工作区或在位于工作区内部时弹窗三选一；草稿经新会话的 `requestDraftInitialization` 写入并聚焦输入框，不自动发送。完整设计与未验项见[系统右键菜单详细设计](../plugins/forge-plugin-desktop-actions.md)。

**工作区页面重启桥**：`workspaceDesktopBridgeScript()` 在主窗口内容视图加载非状态页后注入，为工作区页面冻结只读的 `window.heluoDesktop.restartWorkspace()`；此方法只把当前页面地址切到页内锚点 `#heluo-restart-host`，不暴露任意命令或文件系统能力。主进程只在主框架发生该页内导航、当前不在状态页、工作区已加载且地址仍属于已加载的受信工作区 origin 时受理，调用 `workspace-controller` 的 `restartWorkspaceHost()`：退出或更新交接中、首启重试中、更新操作或停止挂起中、已有重载在进行或宿主引用不在时拒绝；否则先有界等待本机工作台宿主进程退出，超时转既有失败恢复，成功后清除运行时引用并经既有启动重试在同一窗口重新拉起宿主，不改写 profile 清单、不重启 Electron 主进程，也不预置或清除凭据。工作区页面需由自身脚本承载桥调用；没有桌面壳时应以普通网页方式工作，不声明一键重启可用。

**窗口组成**：macOS 与 Windows 采用 `titleBarStyle: 'hidden'`：系统标题栏隐藏，窗口里没有壳自绘的标题栏或其他边框，`WebContentsView` 铺满整个客户区（`barHeight: 0`）。最小化、最大化（macOS 为缩放）与关闭是系统自己的按钮，直接叠在内容上。macOS 的红绿灯在左上（`trafficLightPosition: { x: 14, y: 14 }`）；Windows 以透明 `titleBarOverlay` 在右上显示三个按钮，高度 36。内容页加载完成后，壳以 `insertCSS` 把顶部设为拖拽区、交互控件放行，并让页面为原生按钮留出位置：macOS 的侧栏头部让出红绿灯下方，让出的空间与窗口顶边 12 像素整条都是拖拽区，不依赖页面是否有自己的顶栏；Windows 的顶栏自按钮起点起留空（见 §5「window-chrome」）。Linux 保留系统框架。窗口与内容视图采用系统浅深外观对应的背景色（浅色 `#F4F8FC`、暗色 `#090E1A`）和默认最小尺寸（`960×640`，以主显示器可用空间为上限），并随 `nativeTheme` 变化同步；Windows 同步 `titleBarOverlay` 的按钮配色 `#0E2A52` / `#F1F5F9`。窗口自身不加载任何页面；所有跨平台菜单入口（macOS 原生中文应用菜单、系统托盘与 Windows/Linux 无托盘「帮助」菜单）共享 `src/desktop-commands.mjs` 定义的统一命令模型，并由 `tray-controller.mjs` 的 `syncMenus` 与 `dispatchCommand` 统一刷新与分发。macOS 设置本地化中文应用菜单（「小原 Work」「文件」「编辑」「视图」「窗口」「帮助」），保留系统原生 `role` 项（服务、隐藏、复制/粘贴、最小化、前置窗口等），绝不暴露内部包名 `@heluo/forge-desktop`；无边框 Windows 窗口与有托盘的 Linux 窗口不设置窗口应用菜单栏。「设置…」经由工作台显式版本化契约 `window.__heluoDesktopCommand`（v1，由 `@heluo/forge-core-iam` 启动器在 `settings.launcher` 挂载期间注册并在卸载时清理）触发，调用前先做同源校验，工作台未就绪时禁用，契约不可用或失败时记 `menu.settings-open-failed` 并给出可观测对话框提示，不绕过导航与 IAM 校验。引导页（`brand/status.html`）显示小原 Work 主图标，缺图时保留产品名称、状态和操作。状态页、工作区与更新浮层均隔离执行，无 Node 与 `preload`。主进程经 `did-navigate-in-page` 核对状态页的本地文件与主框架后受理自愈操作。

**渲染进程异常自愈**：工作台的渲染进程在 `WebContentsView` 上，`render-process-gone`、`unresponsive` 与 `responsive` 均挂在该视图的 webContents 上；窗口自身的 webContents 从不加载页面，不能作为工作台卡顿的观察点。`clean-exit` 是正常结束（同源导航可能换进程），不计入崩溃；退出中的结束也不处理。`launch-failed` 与 `integrity-failure` 两类结束重载也不会恢复，不占用重试预算：首次结束即停在 `status.html`，错误码保留各自的 `RENDERER_LAUNCH_FAILED` 与 `RENDERER_INTEGRITY_FAILURE`，以便呈现对应因果的指引。其余结束按 60 秒滑动窗口计数：前两次自动重载页面，退避分别为 1 秒与 3 秒，重载只换页面，仍在运行的 `dsh` 服务与其中的任务不中断；第 3 次停在 `status.html`，错误码 `RENDERER_CRASH_LOOP`，主操作「重新加载工作台」经 `#heluo-reload-workspace` 受理。崩溃前的工作台地址（含当前路由与 launch token 的地址）只留在内存中作为重载目标，不进入日志；地址不属于受信 origin 时重载 origin 本身。重载前检查运行时的快照：服务已退出时先有界停止并清引用，再走既有的工作台启动重试，不向已退出的地址发请求。页面加载期间的渲染进程结束由同一恢复路径处理：Chromium 对加载的拒绝不会升级为致命启动失败，恢复路径先于加载失败裁定完成。更新操作进行中发生的结束先记为待恢复；更新流程结束而应用未退出时立即重载，更新停止工作台并重启时由更新流程接管。工作台持续无响应超过 15 秒时等待期照常计时：窗口在前台则记录 `renderer.unresponsive-timeout` 并弹出原生对话框，不在前台则保留到窗口重新获得焦点时提示。恢复响应清除等待；若提示打开期间页面恢复，两个选项都不再执行。挂起的渲染进程不会处理下一次导航，选择重载时先使其崩溃（`forcefullyCrashRenderer`），再由 `render-process-gone` 的恢复路径立即重载页面；服务仍不重启。若预期的结束在短等待内没有到达，回退为直接重载页面本身（记 `renderer.unresponsive-reload-timeout`），不再静默丢弃这次请求；回退重载被拒时重新布防无响应等待，页面不会永久卡在无提示状态。跨状态切换（状态页呈现、工作区进入）会清理上一页面遗留的过期提示、待执行重载与强制结束标记；崩溃地址（含 launch token）在非「重新加载工作台」状态页与窗口关闭时同样清除。状态页自身的渲染进程结束只重载一次状态页，避免状态页循环。`status.html` 带严格 CSP（`default-src 'none'; img-src 'self' file:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`）与 `prefers-reduced-motion` 适配，仍保持零 preload、零外链。图片显式放行 `file:`：页面经 `loadFile` 加载，吉祥物不能依赖 `'self'` 对 file 源的匹配细节；该策略不放开网络、脚本或表单。

**自动电脑操作实时预览降级**：Forge 不接入官方 Desktop 的 GPU 共享纹理链路：工作台是普通嵌入式 `dsh web`，没有 `dsh-desktop-host`、共享纹理接收端与纹理 preload，上游 `dsh-app-cast` 的预览在 Forge 上必然失败。企业底座停用 `@deepseek-ai/dsh-app-cast` 行（带 name 守卫）后，该插件不再向 `cuaPreviewPreference` 注册，Computer use 权限页不再出现「显示实时预览」开关。`ui-cua` 的用户配置、核心 CUA 的权限、应用授权、观察、截图与输入不受影响；共享的 `frame-forwarding` 与 `cua-animations` 行保持上游形态。详见[企业账号与模型组合包设计 §5.1.11](../plugins/forge-enterprise.md#5111-应用投屏实时预览降级)。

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
classifyTarget(url, { origin })  // 'load'（本机服务同源）| 'external'（http/https，交系统浏览器）| 'block'
permissionAllowed(permission, details, isTrustedPage) // 仅接受通过调用方校验的主框架剪贴板写入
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

### 壳内企业认证

壳启动内嵌 Host 时声明桌面登录方式。工作区主框架通过同源固定路径发起认证，壳消费该动作并以工作区已有的宿主会话调用 IAM 管理接口。授权页在主窗口所拥有的认证窗口内显示，使用独立的内存浏览会话。授权页与同源 MFA 默认使用 HTTPS。受信员工包可固定放行单个 HTTP 认证 origin，合成验收可显式开启字面回环 HTTP。本机回调只放行本次授权地址与状态。认证视图采用 Electron 渲染进程沙箱。额外窗口、下载、外部协议及超出许可范围的认证导航会终止本次尝试。

主窗口持有可调整大小的非模态认证窗口。macOS 与 Windows 按主窗口所在显示器的工作区居中，Linux 由窗口管理器放置，尺寸与位置全程使用 DIP。首选 1180×840 并保留 80 DIP 余量，最小 880×640。工作区不足时以工作区为上限，跨屏后按实际客户区重新布局。正常窗口的尺寸写入 `userData/iam-window-size.json`（schema 1，临时文件原子替换），最大化、最小化和全屏几何不记录；记录缺失、损坏或版本不符按无偏好处理，写入失败只记受控错误码，不影响登录。

工具栏由壳自绘，占 52 DIP，保持 100% 缩放。认证视图采用响应式布局，视口宽度随客户区变化，超过 1440 DIP 时以 1440 DIP 居中。客户区宽度达到 1024 DIP 时按 100% 显示，更窄时等比缩小，倍率下限为 0.8。窗口尺寸变化、主框架导航提交及加载完成后应用倍率。缩小时先应用倍率再更新视图边界，放大时先更新边界再应用倍率，以免两项更新分帧生效时视口掉到桌面断点以下。目标 IAM 的可读宽度、表单与二维码验收按 [PLAN-037](../../plans/2026-12-05-desktop-iam-presentation.md#42-实施与验证出口) 执行。

工具栏按阶段显示「正在准备企业登录」、平台名和校验后的授权站点 `origin`，或「本机回调」。例如「统一身份认证平台 · https://iam.corp.example」。站点信息含协议、主机与可选端口，排除路径、查询串和片段。HTTPS 显示锁图标，HTTP 标注「未加密」。平台名默认「统一身份认证平台」，随包统一配置文件 `enterprise-config.json` 的 `config.desktop.presentation.iamDisplayName` 可覆盖该名称。构建期由发布配置文档的 `common.desktop.iamDisplayName` 设置，该段缺失或值不合规时使用默认名。工作台启动时，平台名、HTTP 策略、可用的更新配置与命令行修复共用一次员工包完整性校验。校验异步执行、摘要按流读取并有界并发，主进程在哈希期间仍可绘制窗口与状态页。同一启动内按包目录与清单摘要单飞复用；重试首启、重置桌面配置与用户主动发起的命令行修复丢弃已有答案后重新校验。校验失败仍以 `ASSETS_INVALID` 拒绝，候选目录不存在仍为 `ASSETS_NOT_FOUND`，安全边界不变。

主进程在工具栏加载后写入状态，保留其内容安全策略与取消动作校验。认证页面保持 IAM 提供的内容。状态写入成功且尝试仍活跃后加载授权页，窗口关闭或过期后到达的结果丢弃。目标就绪日志仅记录授权站点 `origin`，尝试结束日志记录终态。

同源 IAM 页面显示密码和 MFA 校验结果，用户可在原窗口重试。认证窗口使用 Host 返回的授权截止时间。Host 完成校验并提交授权后，认证窗口关闭；未保留登录会话时一并清理其浏览数据。Host 回调错误页在认证窗口中显示处理指引。认证视图或工具栏聚焦时，可单独按 Escape 关闭；工具栏的取消按钮和窗口关闭共用这一处理。关闭、超时或拒绝导航时，壳通过 Host 取消本次授权并释放视图。主窗口聚焦时由工作台接收焦点并处理更新提示，重复点击受信登录入口时聚焦现有认证窗口。回调已由 Host 处理时，壳根据 Host 返回的终态决定提示。安装更新和等待 Host 停机期间，壳拒绝新的认证请求。桌面授权单独存放在本机凭据库，首次进入壳内认证版本时重新登录。认证窗口所有权和 Chromium 分区约束适用于应用交互，运行于主进程的同权代码仍具有宿主权限。

企业环境启用以现有 IAM 页面、MFA 终点及会话注销边界的实机结果为准。应用使用独立的本地 Cookie 和凭据记录，IAM 决定服务端会话的建立、续期和撤销。原生 OAuth 的嵌入式授权限制见 [RFC 8252 §8.12](https://www.rfc-editor.org/rfc/rfc8252.html#section-8.12)。

员工包开启会话保留（随包统一配置文件 `enterprise-config.json` 的 `config.desktop.iam.sessionReuse` 为 `true`，构建期由发布配置文档的 `common.desktop.iam.sessionReuse` 设置）时，认证窗口改用进程内固定的内存分区 `forge-iam-session`：同一进程内的认证窗口与受信窗口共用这一个 `Session`，身份平台在其中写下的 Cookie 对下一个窗口可见。分区不带 `persist:`、不写盘，进程退出即失效；认证成功或本进程已有保留会话时，取消、失败或超时不再清理分区；本进程尚未成功保留会话时，取消、失败或超时丢弃该次尝试留在分区中的数据。分区的处理器只注册一次，按请求所属的 web contents 分发到各窗口自己的守卫，追溯不到守卫的请求一律拒绝。子资源按地址白名单与本机地址判定 Fail-Closed：无法解析、含凭据、非明确放行协议，以及回环字面量、回环别名、通配本机名与 IPv6 映射形式都会被拒绝，除非该地址的 origin 正是窗口自身页面所在的 origin。未开启时每次尝试使用独立分区并在结束时清理，行为不变。

壳内登录成功时，壳从宿主的当前会话接口读取登录员工的主体并锁定；该读取失败或不可用时，由状态推送流的首个非空主体补全。保留的会话只在宿主报告下列情形时释放，壳不另设计时器：宿主的状态推送流（`GET /api/forge-iam/events`，壳以工作区会话订阅）报告员工已登出或无配置、`IAM_CLIENT_AUTH_CHANGED`，或所报主体与锁定的登录主体不一致。释放按单飞合并，并发调用共享同一次释放；释放时先记事件，再逐个结束展示在该会话里的全部窗口（单个窗口通知失败不跳过其余窗口与清理），清空分区的存储与缓存、断开连接并停止订阅。清理进行中的新登录与受信窗口等待清理完成后才使用分区；下一次壳内登录成功后重新保留。令牌过期与宿主不可达不释放：宿主仍持有该员工的会话，Cookie 的有效期由身份平台决定。免密窗口因此是进程存活与服务端票据有效期的交集；共享终端的暴露由操作系统锁屏策略与 IAM 侧有效期约束，壳不设空闲超时、定时清理或绝对上限。

受信打开是底座在宿主内向插件提供的能力 `ctx.iam.openTrusted({ pluginId, url, reason })`：插件自己的授权页需要企业统一登录时调用，壳在保留的会话中打开该地址的窗口，用户不必再次输入企业账号。调用经子进程 IPC 句柄上的通道 `heluo-desktop-iam/1` 到达壳：请求为 `{ type: 'open-trusted', id, pluginId, url, reason }`，答复为 `{ type: 'open-trusted-result', id, opened, origin | code }`。壳在开窗之前依次判定，任一不成立即拒绝，不开窗口，也不交给系统浏览器：会话保留未开启（`TRUSTED_OPEN_UNAVAILABLE`）、请求不良构（`TRUSTED_REQUEST_INVALID`）、员工包没有为该插件登记（`TRUSTED_PLUGIN_UNKNOWN`）、地址不是不含凭据的绝对 http(s) 地址或超过 8 KiB（`TRUSTED_URL_INVALID`）、地址的 origin 不在该插件的登记内（`TRUSTED_ORIGIN_NOT_ALLOWED`）、壳在本进程内尚未成功登录而不认识身份平台（`TRUSTED_SESSION_UNAVAILABLE`）。窗口无法就绪时答复 `TRUSTED_WINDOW_FAILED`，具体原因只进事件日志。底座在发送之前另做判定：只在桌面形态且有通道时发送，员工会话经 `getPrincipal()` 当场确认否则以 `IAM_NOT_SIGNED_IN` 拒绝，请求形状不合以 `IAM_TRUSTED_OPEN_INVALID` 拒绝；壳的拒绝码映射为 `IAM_TRUSTED_OPEN_*` 错误码抛出，其中「未开启」与「无会话」对插件同为 `IAM_TRUSTED_OPEN_UNAVAILABLE`，插件按没有该能力处理并走自己的既有路径。

受信来源只有三类：员工包为该插件登记的伙伴 origin、壳自己上次成功登录时观测到的身份平台 origin、员工包为该插件登记的回调地址。前两类按精确 origin 匹配，不做通配与子域匹配；回调地址按 origin 加路径匹配，查询串归协议（授权码与 state 不参与匹配），不允许片段。身份平台的 origin 只取壳自身登录的观测值，不由插件给出。登记写在随包统一配置文件的 `config.desktop.iam`（`trustedOpenOrigins` 与 `trustedOpenCallbacks`，每个插件一组），构建期由发布配置文档的同名键以 `插件包名=地址` 的列表给出，与员工包摘要清单同信任链；壳不读运行时可在本机修改的 profile 配置。两项登记作为一个整体判定，任一项不合形状即整体按未登记处理；`allowedHttpOrigin` 与 `sessionReuse` 各自独立判定，登记无效不放宽它们，也不影响它们。回调地址须为回环字面量（`127.0.0.1` 或 `[::1]`）、固定端口与非根路径，不带查询串与片段，使用受信打开的插件因此须使用固定回调端口。老壳读到新键会忽略，插件得到「无可借用」后退回自己的既有路径。

受信窗口是独立窗口，复用认证窗口的壳自绘工具栏与沙箱视图。工具栏显示当前提交页面的 origin 与传输是否加密：身份平台的页面显示平台名，其余页面（包括初始加载中的伙伴站点）显示「企业账号授权」。视图只允许主框架导航到该插件的登记 origin、身份平台 origin 与回调地址；登记 origin 与身份平台允许任意 HTTP 方法的同源表单提交，回调仅允许 `GET`。子框架只允许登记 origin；额外窗口、下载、设备权限与越界请求一律拒绝并结束窗口（`blocked`）。视图提交到回调地址即自动关闭（`callback`）；取消按钮、Escape 与关窗为 `cancelled`，会话被释放时为 `released`。壳不理解插件的协议，不读取授权码；插件只得到「窗口已打开」与 origin，得不到 Cookie、令牌或分区句柄。窗口缺少仍在运行的主窗口时不创建窗口并按 `TRUSTED_WINDOW_FAILED` 拒绝；工具栏就绪前会话已被释放时按 `TRUSTED_SESSION_UNAVAILABLE` 拒绝。

`pluginId` 是调用方对自己的称谓。同一进程内同权代码可以报任何名字：壳对它的核对服务于审计归属与防止笔误，并让「某插件在某时刻打开了某 origin」这条记录有所指，不构成准入证明。这些检查守住的是窗口去的地址，守不住的是谁报了插件名。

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

## 6. 权限、凭据与数据

| 项 | 处理方式 | 生命周期 | 失败时 |
|---|---|---|---|
| launch URL | 带进程令牌，只交给内容视图加载；事件、错误体与运行时快照里只有 origin，事件日志也只记 origin。日志里本机服务的输出中，任何地址都不带查询串与片段，任何 `token=` 都不带值 | 随子进程 | 视为启动失败 |
| 随包交付的密钥 | 安装器通过随包纯 Node（`RUNTIME_NODE`）执行插件 `heluo-forge.mjs`，按包内密钥清单核对后入库，IAM 客户端密钥与其余各条都算。交付目录可写时逐条入库并删除源文件；Linux DEB 的系统目录里保留密文（见下文）。不随包交付的保密客户端密钥由管理员在首次 IAM 登录前预置 | 目标用户的本机凭据库；可写交付的源文件在入库后删除，DEB 内的密文随应用包 | 写入失败时以错误码停止并保留未处理的文件；密钥与取值不进日志 |
| 凭据存储 | forge-credentials-keychain 的 SQLite 值级加密与 0600 密钥文件，不使用系统钥匙串 | 随操作系统用户的应用数据目录（macOS `~/Library/Application Support/HeluoForge`、Windows `%LOCALAPPDATA%\HeluoForge`、Linux `$XDG_DATA_HOME/HeluoForge`），与 `DSH_HOME`、profile 无关 | 见该包失败模式 |
| 首启标记 | 应用用户数据目录下的 `first-run.json`，记录员工包清单摘要、profile 和内置 DSH 版本 | 直到员工包、profile 或内置 DSH 版本变化 | 标记或实际 profile 缺失时重做首启 |
| 本机服务进程租约 | 应用用户数据目录下的 `runtime-pid.json`（schema 1，临时文件原子替换，0600），记录壳启动的本机服务进程号、profile、端口与壳可执行文件路径。进程被观察到退出即删除；壳被强杀时文件保留，供下次启动核验遗留进程（§8） | 每次本机服务启动到退出 | 读取失败按无租约处理；写入失败只记受控错误码，不影响启动 |
| profile 归属 | 壳只创建、安装与启动 `$DSH_HOME/profiles/heluo-desktop`；其他 profile（上游预设的 `web`、官方 Desktop 的 `desktop`）不读不写。profile 不存在时由安装器经内嵌运行时从 web 模板创建 | 随 `$DSH_HOME` | 创建失败即 `FIRST_RUN_FAILED`，不进入工作区 |
| profile 版本兼容 | 壳以子进程最终采用的 `DSH_HOME` 定位专用 profile。标记记录的 DSH 版本变化、首启写包前发现既有 profile 仍为前代 `@heluo/forge-enterprise`（未含 `@heluo/forge-enterprise-bundle`），或托盘重置时，持该端安装维护锁撤销受管 CLI 登记并归档旧 profile，再由安装器重建；缺少 `dshVersion` 且已兼容当前底座的同版本复用路径保持不变。归档前在 profile 同级记录本次恢复的原 profile。首个同源工作台主文档返回 HTTP 2xx 并完成加载后，待确认记录转为已确认，保留所指原归档并轮换其余自动备份。已确认的旧记录仅供回读，后续启动保留后来生成的归档。手动备份及共享数据保留 | 从首次归档到工作台加载成功，恢复记录跨进程保留 | 维护锁忙时保留旧 profile 和首启记录。启动失败或归档记录无法核实时保留备份。`PROFILE_INCOMPATIBLE` 确认子进程退出后，提供托盘「重置桌面配置并重试」。首启因 `PNPM_VERSION_UNVERIFIED` 或 `PROFILE_INVALID` 停止且 `profileDir` 存在时，连续重置不足 2 次前提供状态页与托盘的「重置并重试」入口，归档备份后重建重试；达到上限后仅保留重试。端口冲突、可恢复连接错误和工作台 HTTP 错误走原页重试 |
| pnpm store 不一致 | `node_modules` 关联到另一 store 时 pnpm 拒绝继续装包（`ERR_PNPM_UNEXPECTED_STORE`）。底座契约 v1 保留现场，要求维护者核对原 store 与制品；仅历史员工包保留受限自愈，在自有 profile 上获授权后才清理依赖目录并重试一次，不清理共享数据 | 随 `$DSH_HOME` | v1 为 `PROFILE_STORE_MISMATCH`；历史修复失败为 `PROFILE_RESET_FAILED` 或 `PROFILE_STORE_MISMATCH` |
| store 预检 | 当 `profiles/heluo-desktop/node_modules/.modules.yaml` 已存在时，壳使用载荷 Node 和 pnpm 在目标 profile 解析 store，探测到时以 `--pnpm-store` 传入；尚无依赖记录时跳过该次预检进程。底座契约 v1 在预检或包操作发现 store 不匹配时以 `PROFILE_STORE_MISMATCH` 停止，不清空现有依赖树。历史员工包才可在安装器支持且壳授权时使用 `--reinstall-on-store-mismatch` | 随首启尝试 | 探测不到不是新 profile 的错误；v1 的实际冲突交维护者恢复 |
| `$DSH_HOME` 下跨 profile 共享的状态 | 会话（`$DSH_HOME/sessions`）与官方凭据（`$DSH_HOME/.credentials.yaml`）在 `$DSH_HOME` 顶层，同一 `$DSH_HOME` 下的所有 profile 共用；设置与默认模型写入各 profile 自己的 `cordis.patch.yml`，不共用 | 随 `$DSH_HOME` | — |
| 企业会话在其他 profile 中的可见性 | 企业插件的管控范围是装载它的 profile。同一 `$DSH_HOME` 下不带企业插件的 profile（例如员工自行运行的上游 `dsh web`，或本机 Web 版退役前留下的 `web`）能列出壳产生的会话，并在该 profile 里改用它自己的模型续写。合规要求企业会话不出现在其他界面时，壳改用独立的 `DSH_HOME`，代价是不再与终端企业版共用会话（§12） | — | 接受，不处理 |
| 窗口按源保存的界面状态 | Web 客户端把会话草稿与视图选择（`dsh.conversation.<会话>`）、快捷键覆盖（`dsh.keybindings.v1`）、右侧栏状态、日程的常用时区和终端 shell 选择存在窗口的 `localStorage`，按源隔离而源含端口。壳的端口固定，窗口的源跨启动不变，这些状态得以保留；端口若交由系统分配，每次启动的源都不同，它们会在每次启动时重置（静态阅读内嵌运行时 0.2.1-rc.3 的客户端得出，未实跑）。上游 Desktop 从固定源 `dsh-app://app/` 加载界面，同样不受端口影响 | 随应用数据目录下的窗口会话存储 | — |
| 主窗口几何 | 应用数据目录下的 `window-state.json`（schema 1，临时文件原子替换，0600），保存正常态位置、尺寸与最大化标记，不保存最小化与全屏；可用 `windowStatePath` 指向其他路径 | 跨启动保留，直到用户真实移动、缩放或切换最大化；启动回退与裁剪不覆盖已保存记录 | 记录缺失按无偏好；读取失败记 `WINDOW_STATE_UNREADABLE`、内容损坏记 `WINDOW_STATE_INVALID`、写入失败记 `WINDOW_STATE_UNWRITABLE`，均记 `window.state-error` 且不阻塞启动 |
| 桌面偏好 | 应用数据目录下的 `preferences.json`（schema 1，临时文件原子替换，0600）：`zoomFactor`（`0.8–1.5`）、`openAtLogin`（默认 `true`）、`globalHotkeyEnabled`（默认 `false`）；可用 `preferencesPath` 指向其他路径 | 跨启动保留，直到用户修改 | 缺失或不可用按默认值；内容损坏、结构不符或字段越界记 `PREFERENCES_INVALID`，读取失败记 `PREFERENCES_UNREADABLE`，写入失败记 `PREFERENCES_UNWRITABLE`（`native.preferences`），均不阻塞启动 |
| 开机自启 | 仅打包版托盘提供「开机自动启动」勾选项（默认开启）：macOS/Windows 调用 `app.setLoginItemSettings({ openAtLogin, openAsHidden: true, args: ['--hidden'] })`；Linux 写/删 `$XDG_CONFIG_HOME/autostart/heluo-forge-enterprise.desktop`（未设置或非绝对路径回退 `~/.config/autostart`），`Exec` 带 `--hidden`，仅用户目录、无需 root | 随系统登录项或用户配置目录 | 注册或写入失败时回滚勾选与偏好并提示（`openAtLogin.failed`） |
| 全局唤起热键 | 默认关闭；仅打包版托盘提供「全局快捷键唤起」勾选开关，默认组合 `CommandOrControl+Shift+X`：窗口可见且聚焦时隐藏，否则唤起；应用退出、失败退出与更新交接时调用 `unregisterAll()` | 随应用进程 | 注册冲突时记 `hotkey.conflict`、提示并保持关闭，不崩溃 |
| 日志 | 应用数据目录的 `logs/` 下有两份，都只对其所有者可读写（0600），写不进时照常运行，磁盘占用有界。**首启日志 `first-run.log`**：每次首启尝试的安装器结论（错误码、原因、处理、回显与警告）；本机服务启动失败、或运行中的服务导致应用退出的每一次失败，记错误码、说明、进程的退出码或信号（没有观察到退出时不记），以及该进程标准错误与标准输出各自的尾部——每路至多 60 行、8 KiB，单行至多 600 字，空行不留，有省略时首行注明。这段输出只在日志里，状态页给出错误码、指引与日志位置。进日志的输出里任何地址都不带查询串与片段、任何 `token=` 都不带值，运行时快照与日志写入处各抹一次。不记环境变量、客户端密钥。没有地址、也没有 `token=` 在前的值不被识别，本机服务自己打印的其他内容按该服务自身的信任处理。体积超过 2 MiB 时轮转为 `first-run.1.log`，保留最新 2 份；轮转做不成时条目照写，不构成应用失败。**事件日志 `shell-YYYY-MM-DD.log`**（`log.mjs`）：一行一条，依次是本地时间（带时区偏移）、级别、事件与 `键=值` 字段；按天分文件，日志创建时删除早于最近 7 天的旧文件，并在跨天写入新文件时再删一次（长期不重启的壳也守保留期），只删自己命名的文件；单日文件超过 10 MiB 时轮转为 `shell-YYYY-MM-DD.1.log` 并保留 3 份轮转副本，过期日期连带删除其轮转副本。记什么见 §9。每一行都经同一道清洗：地址去查询串与片段、`token=` 去值、折成一行并限长 2000 字；名字含 secret、password、token、cookie、authorization、credential 或 api key 的字段只留名字。`HELUO_DESKTOP_LOG_LEVEL` 取 `debug`、`info`（默认）、`warn` 或 `error`，为 `debug` 时每行同时回显到标准错误。托盘的「打开日志文件夹」打开 `logs/` | 随应用数据 | 写不进时照常运行，不构成启动失败 |
| 渲染进程权限 | Electron 的权限检查和请求使用同一默认拒绝规则。仅应用内容视图的主框架可申请 `clipboard-sanitized-write`，页面须为已完成加载的同源回环工作台或当前壳自带的状态页文件。读取剪贴板、子框架、其他视图与企业认证会话的权限请求均拒绝。引导页、工作台与更新浮层均不配置 preload | 随窗口 | 写入被拒绝时由当前复制入口处理。诊断页选中文本供手动复制 |
| 壳内登录会话的保留 | 员工包开启后，认证窗口与受信窗口共用进程内的一个内存分区（`forge-iam-session`，不带 `persist:`），身份平台的 Cookie 在其间可见；不写盘。释放只由宿主的状态推送流触发：员工登出、客户端认证变化或主体变化。壳不设本地过期 | 进程存活；登出、切换账号或客户端认证变化时清空 | 保留未开启时每次尝试独立分区并在结束时清理；推送流断开后隔 2 秒重开，宿主重启后按其当前状态重新判定 |
| 员工包的信任模型 | 摘要校验证明包与其写出时一致，不证明来源：清单文件与摘要清单不带签名，能改写包的人同样能改写它们。壳自身的代码与包在同一安装目录、受同一保护，所以完整性由分发渠道与安装位置守护。不做签名验签：验签公钥若随包或随壳交付，不构成外部信任锚；安装包签名与公证是本计划的非目标 | — | 见 §8 |
| 内网更新源的信任模型 | HTTPS 与清单验签都是可选项：验签公钥未配置时不验签，清单只提供 SHA-512，它与安装包同源，只防损坏、不防冒充；内网 `http://` 由打包人员显式开启并随包记录。两项都不启用时，更新来源的真实性由内网更新站的写权限与网段安全守护——能改写更新站或同网段流量的人，可以向所有检查更新的员工电脑推送任意安装包 | — | 2026-12-02 负责人裁决企业内网采用 `http://` 且不验签，上述风险已知悉；见 [CORP-DSH-PLAN-026 §4.2](<../../plans/2026-11-19-desktop-bundle-packaging.md>) |
| 企业资产的路径 | 摘要清单列出的每个路径都必须是包内的普通文件；任一级是符号链接即拒绝，否则校验会落到包外的文件上，该文件随后还会以包内身份被使用 | — | `ASSETS_INVALID` |
| 密钥文件 | 完整性校验允许已处理的密钥文件缺失：`secrets/` 里清单列出的文件可以不在，清单文件与清单未列的文件不行。四端随包小原归档单独校验，其他必需清单文件缺失即拒绝 | 源文件按 §7 的交付条件处置 | 首启失败，按原文件与日志核对后重试 |
| 随包 pnpm | dsh 的每次包操作（首启安装、应用内安装插件）都由载荷的 Node 运行载荷的 `bin/pnpm.mjs`，不查找 PATH 上的 pnpm，也不改写用户包管理器配置；pnpm 的全局目录与 store 沿用用户设置。受管底座的包操作保护限于该 Host 进程及目标 profile。包脚本若需要 PATH 上的 `node`（例如原生插件构建），不在载荷 pnpm 的覆盖范围内 | 随应用（载荷内） | 缺失即拒绝启动（`EMBEDDED_RUNTIME_MISSING`） |
| 安装器能力 | 按员工包安装器声明传参；`--pnpm-from-host` 是硬前提。支持 `--maintenance` 时，仅由尚未启动或已确认停止自有 Host 的壳调用；配有研发制品时用 `--engineering` 交给受支持的安装器。桌面壳维护 `heluo-desktop` 时，安装器须同时声明 `maintenance` 和 `desktop-xiaoyuan` 才会收到小原装配请求。安装器声明 `defer-cli` 与 `timings` 时，首启请求延后命令行登记并带回各步耗时；同时声明 `split-cli-registration` 时，安装器在返回 `deferred` 前发布登记文件，只把 PATH 暴露留给壳；旧安装器不接收这两项，照旧自行登记、不带耗时。声明 `defer-toolchain` 时桌面首启延后研发 CLI 工具链对账至工作台加载后执行；声明 `runtime-patch` 且员工包安装器与 `app.asar` 内随包核验器逐字节一致时传入 `runtimePatch` 合并校验门禁。受管离线包操作隔离用户 npm 配置：profile 无 registry 依赖时用空配置与哑源，存在 registry 依赖时临时配置只保留默认与 scoped registry 行并保持 `offline=true`；缓存缺失报 `PROFILE_OFFLINE_META_MISSING`，留存可恢复锁时按 `INSTALL_FAILED` 提供重置并重试。历史安装器不接收它未声明的参数，不按底座契约 v1 计入受管证据 | 随员工包 | `INSTALLER_CAPABILITY_MISSING` 或 `FIRST_RUN_FOUNDATION_UNVERIFIED`，保留配置并提示检查配套制品 |
| 内置运行时的位置 | `DSH_PRIMARY_RUNTIME` 由壳在合并完继承环境之后设置，并从 GUI 与登录 shell 两处继承的环境里剥离：用户 shell 配置里的同名值到不了 `heluo-desktop` profile，到达子进程的只有应用随包的那一份。壳不读载荷内容；Windows 上上游工具在原处使用载荷，macOS 与 Linux 上首次调用时复制到 `DSH_HOME` 下 | 随应用；macOS 与 Linux 的安装副本随 `DSH_HOME` | 缺失、清单不可读或目标不符时拒绝启动（`EMBEDDED_RUNTIME_MISSING`） |
| 登录 shell 环境 | 合并进子进程的环境是用户自己的环境，与在终端运行 dsh 相同，不构成安全边界。壳只剥离会改变内嵌运行时工作方式的 Node 与 Electron 开关，以及内置运行时的位置变量。库注入类变量（`LD_PRELOAD`、`DYLD_*` 等）保留：企业的终端管控常经它们注入，剥离会让内嵌运行时脱离企业自身的管控，而用户 profile 本身就是可执行代码 | 随用户环境 | — |
| 登录 shell 环境缓存 | 应用数据目录下的 `shell-env-cache.bin` 与 `shell-env-cache.key`，均仅所有者可读写（0600）。留存的是登录 shell 相对图形进程环境的差量，整份记录经 AES-256-GCM 加密，密钥是同目录下随机生成的 32 字节文件，以认证标签绑定；任何环境变量都不以明文落盘。差量全量留存，不做按名字过滤：命中缓存的启动，子进程环境与实时询问一致。密钥与密文同处一个目录，不阻止同账户进程解密，作用是让被单独复制、转发或索引的缓存文件不泄露终端环境，与 forge-credentials-keychain 的「值级加密 + 0600 密钥文件」同一口径。采用条件：同一 shell 路径、同一主目录，启动文件（zsh 的 `/etc/zshenv`、`/etc/zprofile`、`/etc/zshrc`、`/etc/zlogin` 与 `ZDOTDIR` 下的同名文件；bash 的 `/etc/profile`、`/etc/bash.bashrc` 与主目录下的 `.bash_profile`、`.bash_login`、`.profile`、`.bashrc`）的修改时间与大小均未变，且留存未超过 24 小时。只为 zsh 与 bash 留存，其他 shell 每次实时询问。`HELUO_DESKTOP_REFRESH_ENV=1` 让本次启动照常询问登录 shell，答案照旧留存 | 随应用数据 | 读不到、解不开、被改动、过期或启动文件已变，即实时询问；留存写不进不影响启动；应用退出时尚未开始的重新询问被丢弃，进行中的被终止 |

**Linux DEB 凭据交付**。两种架构的 DEB 都保留加密的密钥交付：`secrets/` 清单与它列出的密钥文件，或旧包里 IAM 客户端密钥的那两个文件。包管理器写入的文件归 root 所有，运行桌面壳的账号删不掉，所以交付位于系统包内时，桌面壳让安装器把密钥写入凭据库后不删除原文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)）。打包工具在复制文件时把读权限放开给同组与其他用户，安装后的密文普通账号读得到；这是从固定版本的打包工具源码读出的，成品里的属主与权限尚未在目标机核对。只有旧的明文交付（`heluo-client-secret/1`）在暂存时被剔除，这时暂存的员工包清单改记 `clientSecretEmbedded: false`。写出回执时逐项核对成品：清单与暂存的员工包一致，密钥文件恰好是清单列出的那些，且都是加密信封；回执照暂存的员工包清单声明 `clientSecretEmbedded` 与 `secretEmbedded`。默认目录由包管理器维护，普通用户完成首启和 profile 安装。应用重装会把密钥文件解回安装目录：交付里有 IAM 客户端密钥时，桌面壳用插件自己的命令行确认它仍在凭据库里之后，删除这次交付的全部密钥文件；确认不了就保留，并提示管理员核查。交付里没有 IAM 客户端密钥时没有这条确认命令，重新解回的密文文件留到下一次首启安装，由安装器核对后删除。清单的形态见[企业配置声明与读取机制 §7.3](../../architecture/enterprise-config.md#73-密钥清单与预置)，不随包交付的密钥见[管理员预置与轮换](../../../packages/forge-core-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。

## 7. 流程

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> starting: start()
  stopped --> starting: start()
  failed --> starting: start()
  starting --> ready: 取得 launch URL
  starting --> failed: 超时或提前退出
  ready --> failed: 意外退出
  ready --> stopping: stop()
  starting --> stopping: stop()
  stopping --> stopped: 子进程确认退出
```

**启动**：`start()` 串行。`starting` 期间再次调用返回同一个进行中的 Promise，不产生第二个进程；`ready` 期间返回当前地址。`stopping` 期间调用被拒绝，不在停止过程中重启。

**就绪**：子进程 stdout 出现 `dsh web: <地址>` 行即为就绪，地址经回环校验。子进程在就绪前退出、或超过 `startTimeoutMs` 仍未输出地址，本次启动失败；超时时先终止子进程。这两种失败的裁定在进程结束之后作出：读完它管道里剩下的输出，至多等 `outputGraceMs`——失败前的报告可能还在管道里，端口占用也是从这段输出里读出的。输出疑似端口占用时错误码为 `PORT_CONFLICT`，否则提前退出为 `EXITED_BEFORE_READY`、超时为 `START_TIMEOUT`。裁定一经作出，此后进程打印的任何内容都不再被当作地址；裁定送达前状态保持 `starting`。运行时保留两路输出各自的尾部（至多 64 KiB，自整行起），地址去掉查询串与片段、`token=` 去掉值，供失败记录使用。

**停止**：`stop()` 幂等。取消尚未运行的启动核验；已启动的核验命令收到取消后终止，等待其 `close` 才结束停止。工作台子进程先请求退出，超过 `stopGraceMs` 仍未退出则强制终止。未确认相应进程退出时保持 `stopping`，不重开工作台。壳在工作台启动之外发起的 profile 核对同理：工作台启动失败、命中强制更新或应用退出时，不再有人读取的核对被取消，下次启动重新核对；首启进行中保留它，首启记录要等它的结论。

**不确定时**：任何无法确认的情形都停留在当前状态，不重发命令、不返回旧地址、不报告成功。

**启动与首启**（装配层）：应用就绪后先执行轻量 `preflight`、校验回环监听地址并同步判定是否需要首启，随后**立即开窗建托盘并加载本地状态页**（首启为 `state=initializing&step=1`，日常复用启动为轻量无步进 `state=starting`），随后异步解析登录 shell 环境（`resolveEnv`）。macOS/Linux 的图形进程缺少 `SHELL` 时使用系统账号的登录 shell。登录 shell 按交互式登录 shell 读取，与员工在终端运行 dsh 得到的环境一致：版本管理器多在只有交互式 shell 才读的配置里把工具放进 PATH。每次尝试至多 5 秒，超时或非零退出时改用逐行形式再试一次，仍不可用则保留图形进程自己的环境；每一步失败都记一条 `shell-env.unavailable`（`SHELL_ENV_UNAVAILABLE`）。无法核对登录终端 PATH 时保留绝对命令入口。登录 shell 的答案留存给下一次启动：启动先取留存的答案，同一 shell、同一主目录、启动文件未变且未超过 24 小时，就不再询问；留存读不到、解不开、过期或启动文件已变时照旧询问，没有答案则沿用图形进程环境。`startup.timing` 的 `envSource` 记下这一次是三种里的哪一种。用了留存答案的启动，在工作台页面加载 5 秒后后台再询问一次登录 shell，答案只留给下一次启动，运行中的工作台保持启动时的环境；询问没有结果时留存答案原样不动。询问期间启动文件被改动，这一份答案不留存。启动文件之外的变化（这些文件再引入的文件、`/etc/paths.d` 等）最长到下一次启动才生效。需要首启时按阶段通过 `window.__heluoSetStep` 显示「检查安装文件 → 设置工作环境 → 打开工作台」。窗口显示后壳即读取员工包的更新设置并发起一次更新检查：首启时它在安装期间进行，日常启动时它与 profile 核对并行。结论在工作台启动前读取，单次检查至多 4 秒。成功结论（`idle` 或 `available`）自完成时刻起 120 秒内由连续无中断的工作台启动直接消费；已落定的失败结论不跨暂停复用，超时或进入交互等待/重试（`waiting-iam`、`select-network-zone`、用户重试或重置配置）时清空预取并重新请求，期间发布的强制更新仍会阻断工作台启动。定时与手动检查照旧。命中强制更新时不启动工作台，转入强制更新流程。工作台启动前，壳按租约核验上一次遗留的本机服务进程并回收（§8）；端口仍冲突时按端口列出监听进程做同一核验，确认是本应用遗留的才回收，并自动重试一次启动。准备好后原窗口进入工作台。页面切换保留窗口的隐藏、最小化和后台状态。托盘显示、Dock 激活或再开应用时可唤回窗口。候选目录中第一个带清单文件的即为当前员工包，首启记录与首跑判断共用同一份清单摘要。员工包校验在首个需要它的阶段异步发起，摘要按流读取并有界并发，开窗后的绘制与状态页推进不等待整包哈希；同一启动内按包目录与清单摘要单飞，更新设置、首启、profile 门禁与命令行修复共享这一次结果，重试首启、重置配置与用户主动修复则重新校验。校验随包资产后调用安装器完成插件安装，获准内嵌时同时入库密钥；若目标 `heluo-desktop` profile 已持有受管底座 v1 契约，壳在调用 `runInit` 前即校验来件安装器与底座归档是否满足同一 v1 契约，安装器亦在暂存或写入任何文件前执行同一校验，对历史交付或损坏的 v1 证据拒绝覆盖（`FOUNDATION_CONTRACT_UNVERIFIED`），使既有包、选择、回执与归档保持原样，而全新及既有的合法历史 profile 仍走各自兼容流程。安装器仅对同一次交付读取一次 `.tgz` 与 `enterprise-config.json` 并在内存中沿链复用校验；在确认宿主就绪后与 profile 准备并行预取网络区域探测（复用已读取的 `enterpriseConfig`，任一入口收到任意合法 HTTP 响应后，另一侧在 400 毫秒消歧宽限期后未落定即短路收敛），并在写包或核验期间并行请求 IAM Discovery，到对应阶段才等待结论；Discovery 失败仍在预置这一步、以原来的错误码报告，演练与预检拒绝不访问网络。新建 profile 直接复用模板创建步骤返回的 `--dump-config` 输出作为回滚基线，不重复执行安装前读取；小原插件随受管底座同批离线安装（合并失败时回退为隔离重试）；安装完成后如员工包安装器与 `app.asar` 内置核验器逐字节一致且支持 `runtime-patch`，安装器直接带 `--patch foundation-web.patch.yml` 完成受管底座、`--dump-config` 与 Web 门禁的合并核验，壳直接将通过结论作为本次工作台核验结果写入首启记录而不二次重跑；其余情形仍由 `app.asar` 内源码构建的核验器再复检自有 `heluo-desktop` profile 与有效配置后写首启记录；旧员工包仅提供初装脚本，不需导出新版核验方法。v1 还核对锁定宿主和底座制品证据；自动处理含套件的后续交付时依据独立的用户选择状态记录保留已经确认的卸载（含原生安装后卸载），不写包时亦可识别旧版残留回执并复用合法的原生重装（不补造回执），仍核验精确的底座依赖、成员固定与有效配置。支持归档暂存的随包安装器按员工清单摘要在 `$DSH_HOME/enterprise-archives/` 下持久保存核验过的插件 `.tgz`，profile 引用该位置以支持覆盖升级回退。交付清单和配置由随包企业资产提供。Linux DEB 的普通员工首启仅写用户数据目录。不随包交付的保密客户端密钥由管理员在首次 IAM 登录前预置。随包交付的密钥在可写交付目录里于变更 profile 或写入凭据前校验每个密钥文件可删除，校验失败以 `IAM_SECRET_DELIVERY_NOT_WRITABLE` 停止，入库成功后逐个删除源文件；交付位于 Linux DEB 的系统目录时不做这项校验，也不删除密文（§6）。记录写入前中断时，下次启动由安装器按当前证据决定是否复用或提示维护；受管替换须具备可核验的旧组合；更新应用前应保留原签名应用、旧版底座和随包套件归档并核对原引用仍可访问。若新安装会移除位于应用内的旧归档，由维护者在归档可访问时安排维护；不向已签名应用追加文件。即使首启标记仍在，每次后续启动也核对受管 profile 的制品摘要、选择及有效配置。工作台启动的核对在更新结论待定期间发出，同一次启动只做一次；启动取走并在工作台启动前门禁消费，其间 profile 不被改动；启动以任何方式停下（强制更新、退出、被拒绝）都结束它没取走的核对。首启后的研发套件 CLI 工具链对账若由安装器按 `defer-toolchain` 延后，则在写入 `first-run.json` 时持久化 `toolchainReconcilePending: true`，待首个工作台主文档加载且延后 CLI 登记完成后，持有底座维护锁在后台异步执行：其中 `dsh` 包操作继续经 `embeddedExec`（随包运行时）执行，外部 CLI `--version` 探测与 `@cli-tools/*` npm 检查/更新则经受控且不经过 shell 的 `embeddedToolchainExec` 执行；应用退出或更新交接时通过中止信号终止并有界等待，未完成时保留持久化标记并在下次日常启动工作台加载后自动补偿完成再清除，工作台就绪与首页首帧不等待其完成。原资产目录暂不可用时，已有标记且 profile 仍在只允许进入相同复检，不开放初装、升级或绕过；结构核验失败时不打开工作区。受管 v1 还用壳自带的仅启动期补丁给锁定版官方 Web 监听行和 URL 发布行增加底座服务依赖，未真正挂载就不宣布工作台地址；无需先完成 IAM 登录。可选独立扩展与当前底座版本不匹配时，核验不阻断底座与工作台启动，但须在有效配置中证明该扩展的行都由不匹配当前版本的版本化装配门约束或按字面量停用，否则核验失败；核验结果带出 `inactiveStandalone`，启动链写 `workspace.standalone-inactive` 警告并追加诊断日志。底座安装证据、安全必需配置与研发套件结构仍按原门禁 fail-closed。补丁不写入用户 profile、不改官方宿主。历史交付只走独立的配置兼容检查，不获得 v1 挂载保证。首启记录不是 Host 挂载、管理保护或真实企业登录证据；目标环境判据见[公私版交付方案 §4.3](../../architecture/public-enterprise-bundle.md#43-安装首启与更新)。Host 就绪后窗口改载本机工作台，关闭状态页自愈通道。

**桌面原生交互**（装配层）：工作台内容视图在可信工作台页面接收 `context-menu`，按 `params.editFlags`、选区与 `classifyTarget` 结果生成中文右键菜单；外链沿用普通导航的放行与脱敏日志口径，`HELUO_DESKTOP_DEVTOOLS=1` 之外不提供「检查元素」。`before-input-event` 处理 `Cmd/Ctrl + =`/`+`、`-`、`0` 缩放，步进 0.1、范围 `[0.8, 1.5]`，写入 `preferences.json` 并在工作台加载后恢复；状态页切换时视图倍率重置为 100% 且不改写偏好，IAM 认证窗口、状态页与更新浮层不挂缩放处理。打包版启动时按偏好同步登录项：macOS/Windows 以 `{ openAtLogin, openAsHidden: true, args: ['--hidden'] }` 调用 `app.setLoginItemSettings`，Linux 以 XDG 目录写/删自启条目；启动参数含 `--hidden` 且首启已完成、无强制更新、未落入状态页失败时，主窗口保持收起居留托盘，托盘唤起、首启、强制更新与启动失败仍显示窗口。全局热键由托盘勾选开关默认关闭地注册 `CommandOrControl+Shift+X`，窗口可见且聚焦时隐藏、否则唤起；注册失败回滚开关并提示，退出、失败退出与更新交接时执行 `unregisterAll()`。

**命令行工具**（装配层）：桌面壳自动登记、核对并修复随包工具。登记文件先于工作台启动稳定落盘：`.heluo-iam-cli-target.json` 与共享登记记录发布完成后，DSH Host 才会在挂载时发布绑定回执；PATH 暴露不参与该顺序。首启时安装器声明 `defer-cli` 且支持 `split-cli-registration`，在返回 `deferred` 前发布两份登记文件并记录 `cliprepare` 耗时；壳核对登记与启动器已与当前安装证据一致后，只将 PATH 暴露与工作台启动并行并给出登记的真实结论，安装器自行登记过的沿用其结论；桌面路径复用员工包已校验的企业底座制品摘要，不在修复环节重复计算 `.tgz` 摘要。日常启动时，登记或启动器缺失、陈旧、被撤销或安装器不支持拆分，壳均先等待完整修复发布登记再启动工作台；登记与启动器已与安装证据一致，壳才只把 PATH 暴露与工作台启动并行，且该核对不得改写登记文件。旧安装器声明 `defer-cli` 但未发布登记时，壳同样在启动工作台前补完登记。登记结论按新终端能否按名称执行判定：安装器自身可核验的启动片段，或桌面壳已核验的登录 shell PATH 直接包含目标目录；两者都不成立时保留「需用完整命令」状态与「复制命令」。登录 PATH 只作为判定证据，不据此改写启动文件。登记锁按进程号与进程启动时间识别持有者，安装被强制结束后留下的锁在下一次取锁时回收；桌面端尚无 CLI 登记时，安装前取不到登记锁不中止首启。登记失败写入首启日志，取不到锁时一并记下锁名、属主进程号及两者的时间，不含路径；工作台继续启动。托盘「修复命令行工具」显示当前状态。无托盘时可从窗口的「帮助」菜单进入。仅在用户主动修复后展示结果。用户主动修复时，壳先重新询问登录 shell，按终端当前的环境登记，并以此时的登录 PATH 为证据；启动时并行的例行登记只用本次启动已有的环境。

**退出**（装配层）：退出只从三个入口发生——托盘「退出」、系统自己的退出命令（`before-quit`）与更新交接——都不设确认。先 `stop()`，子进程确认退出后应用才退出；`stop()` 未完成时应用不退出。

**关窗与入口**：系统托盘、macOS 原生中文应用菜单与 Windows/Linux 无托盘「帮助」菜单统一消费 `desktop-commands.mjs` 的命令模型，并由单一入口 `syncMenus`（别名 `refreshTray`）随工作台加载、状态页切换、恢复、更新、命令行修复与退出状态同步，仅在对应界面修订键变化时重建原生菜单。macOS 原生应用菜单提供「关于 小原 Work」「检查更新… / 查看可用更新…」「设置…」「打开日志文件夹」「退出 小原 Work」及保留系统 `role` 的标准编辑/窗口项；Windows 与 Linux 在有托盘时保持无窗口菜单栏，在托盘内提供「显示窗口」「设置…」、恢复/更新项、「关于 小原 Work」「打开日志文件夹」「退出」；无法创建托盘时，窗口「帮助」菜单提供恢复操作、命令行修复、「打开日志文件夹」与「关于 小原 Work」。所有命令点击均经 `dispatchCommand` 做实时状态二次校验与异常捕获，避免过期菜单项或异步对话框异常产生未处理拒绝。窗口控制按钮是系统的：关闭沿用关窗语义——macOS 或有托盘的 Windows、Linux 只隐藏窗口，本机服务与运行中的任务继续，经托盘「显示窗口」、点击托盘图标、Dock 或再次启动应用找回；没有托盘的 Windows 与 Linux 关窗即退出。macOS 的绿灯执行缩放，Windows 的三个按钮为最小化、最大化、关闭。更新浮层可由右上角提示、托盘/应用菜单更新项或窗口内快捷键打开（macOS `⌥⌘U`，Windows 与 Linux `Ctrl+Alt+U`），浮层可用之前相关入口不动作。托盘首行是不可点击的版本与运行状态摘要（`小原 Work v<版本> · 运行中`／`初始化中`／`启动中`／`工作台未就绪`／`正在退出`，无版本时省去版本号），版本号格式化在关于弹窗、托盘首行与提示文本间保持统一，托盘图标提示随关键状态同步（有可用更新、正在下载更新、等待安装更新、更新未完成、需要处理配置、工作台未就绪；无事时只显示产品名）。

## 8. 失败模式

| 场景 | 行为 | 用户可见结果 | 是否可重试 |
|---|---|---|---|
| 首装或需重建 profile 时未找到可用的企业资产 | 抛 `ASSETS_NOT_FOUND`，提示补齐随包 `enterprise-assets` 后在原窗口重试 | 错误提示，无工作区 | 是 |
| 已安装的 profile 未通过当前底座或历史有效配置核验 | 抛 `WORKSPACE_FOUNDATION_UNVERIFIED`；不启动 Web，不用首启标记替代证据。可选独立扩展与当前底座版本不匹配不改写此项：有效配置证明其行已由版本化装配门阻止挂载时，底座校验通过则工作台仍打开 | 错误提示，无工作区；不匹配的可选扩展不挂载，并记警告 | 修复配置或安装证据后重试 |
| 当前员工包不完整：清单或摘要清单缺失、摘要不符、列出的路径是符号链接 | 抛 `ASSETS_INVALID`，不改用其他候选 | 错误提示，无工作区 | 是 |
| 内嵌运行时、随包 pnpm 或内置运行时缺失，或内置运行时不是为本机构建 | 启动前拒绝，`EMBEDDED_RUNTIME_MISSING` | 错误提示，无工作区 | 重新安装应用 |
| 安装器返回非零结论 | 抛 `FIRST_RUN_FAILED`，带安装器错误码；窗口在本地状态页说明原因与下一步，技术明细默认折叠，日志记录安装器的完整结论，应用驻留，托盘菜单「重试企业配置」幂等续跑（2026-11-25 负责人裁决：先开界面、页内提示、后续配置） | 引导页提示，无工作区 | 按页内指引处理 |
| pnpm 拒绝该 profile 的 `node_modules`（由另一个 store 链接） | 受管 v1 以 `PROFILE_STORE_MISMATCH` 停止并保留原数据：首次写入被拒时先逐项核对原包树、原归档、选择、回执与有效配置，全部确认未变时跳过多余重装并释放维护锁以便纠正存储目录后重试，任一状态不明仍保留维护锁；历史兼容路径仅经显式选择才允许清空依赖树重试 | 受管 v1 不进入工作区 | 用原 store 或经管理员核验后维护 |
| 清空 `node_modules` 失败（本身是链接、不是目录，或文件被进程占用）；清空后重试仍报 store 不一致 | 安装器分别报 `PROFILE_RESET_FAILED`、`PROFILE_STORE_MISMATCH`，带原因与处理 | 引导页提示，无工作区 | 退出占用该 profile 的进程，或由管理员核对该机器的 pnpm 配置后重试 |
| 就绪前退出 | `EXITED_BEFORE_READY`（输出疑似端口占用时为 `PORT_CONFLICT`）；在有界停止子进程后、清理运行态引用前记录退出码与两路输出尾部，停留在状态页提供页内「重试」与托盘「重新启动工作台」自愈（若停机超时则兜底弹窗退出） | 状态页错误码、指引、日志位置与原地重试/复制诊断按钮 | 是 |
| 启动超时 | 终止子进程，`START_TIMEOUT`；同上先采集两路输出尾部与退出信号并留在状态页自愈（停机超时则兜底退出） | 状态页错误码、指引、日志位置与原地重试/复制诊断按钮 | 是 |
| 固定端口 30810 被占用：别的程序，或上一次壳异常退出后遗留的 dsh 子进程 | 启动前按租约核验遗留进程：进程存活且命令行与壳入口、二进制名及 `--profile heluo-desktop --port 30810` 参数双重匹配才回收（SIGTERM → 宽限轮询 → SIGKILL）；无租约或仍冲突时按端口列出监听进程做同一核验（Windows 另核对可执行文件路径），回收成功自动重试一次启动。占用者与本应用特征不符、回收被拒或超时、探测不可用时绝不发送信号，`PORT_CONFLICT` 停留在状态页支持原地重试 | 状态页错误码、「本机端口被其他程序占用」指引、日志位置与原地重试/复制诊断按钮（不暴露端口号）；首启日志记占用者类型与处理结论，不记第三方命令行 | 是 |
| 首次打开工作台时连接中断或就绪进程意外退出 | 日志保留运行状态、退出码与输出尾部。旧进程确认停止后，状态页可重新启动工作台 | 原处重试，停机未确认时提示退出 | 是 |
| 工作台已加载后本机服务进程自行退出 | 运行时 `exit` 事件直接驱动：窗口可见时切状态页，以 `EXITED` 与「工作台连接已断开。请点「重试」」呈现，诊断记录含退出码或信号与两路输出尾部，页内「重试」与托盘「重新启动工作台」可原地重启；窗口已收起（隐藏至托盘）时不弹失败页，在原地自动恢复一次，恢复失败再落同一失败页；壳主动发起的退出（应用退出、更新交接、重试进行中、首启安装、电源探测在途）不触发，页面加载完成前的退出仍归加载路径 | 状态页错误码、指引、日志位置与原地重试/复制诊断按钮 | 是 |
| 首个同源工作台主文档加载完成但响应码为非 2xx | `WORKSPACE_HTTP_ERROR`；诊断日志记录 HTTP 状态码，profile 备份与待确认记录保留 | 旧进程确认停止后显示「重试」；停机未确认时提示退出 | 是 |
| launch URL 不是 `127.0.0.1` | 拒绝加载 | 错误提示 | 修配置后重试 |
| 页面请求非本机地址 | 同源放行；http/https 交系统浏览器；其余拦截。服务端重定向只拦截 | 本机内容不变 | — |
| 权限请求 | 仅向可信内容主框架授予剪贴板写入，其他请求拒绝 | 工作台可使用浏览器接口复制内容 | — |
| 桌面偏好或自启写入失败 | 偏好文件缺失/损坏/写入失败按默认值继续；开机自启注册或 Linux 自启文件写入失败时回滚勾选与偏好并提示；全局热键注册失败或冲突时记录警告、提示并保持关闭 | 应用照常运行，托盘勾选与偏好一致 | 可在托盘重试或稍后重启应用 |
| 无托盘时关窗 | Windows 与 Linux 直接退出：先停本机服务，确认它退出后离开。macOS 关窗后可从 Dock 恢复 | 见左 | — |
| 日志写不进（目录不可写，或应用数据目录被删） | 首启日志的条目丢失；事件日志下一行重建目录再写，仍写不进则该行丢失。应用照常运行，不构成启动失败 | 无 | — |

用户在首次安装中请求退出时，原窗口显示「正在退出小原 Work」和自动关闭提示。桌面进程保留单实例锁，直至安装与本次首启复检均已结束；再次启动会唤回同一窗口。两步通过才写首启完成标记，再退出；失败时保留未完成状态，下次启动按原有规则校验资产和配置。安装可能持续数分钟，底层安装器卡住时需要手动处理。

状态页只展示当前可执行的操作。企业配置失败可重试配置；工作台启动失败且旧进程已确认停止时可重新启动工作台。等待停机超时或停止失败时，保留旧进程引用及其诊断，通过原生提示说明下一步后退出。错误码留在日志中，原生提示提供「打开日志文件夹」。下载强制更新期间，状态页以「正在下载更新 vX.Y.Z」为题，显示进度条与一行进度说明（已下载的百分比、已收到的体积、总体积与速率）；进度由主进程经 `window.__heluoSetProgress` 原位告知、只传数字，页面不因进度重新加载，期间不提供任何页内或托盘操作。页内与托盘都在下载失败后开放重试；下载完成后展示该平台允许的交接动作；Windows 员工交付在停机并自动保留受管回滚归档后执行安装交接（无法确认安装范围或目录不可写时定位安装包）。更新源确认解除强制更新时，工作台复用这次检查结果继续启动。首次加载工作台时，壳核对主框架所在的回环源和主文档状态码。目标主文档返回 HTTP 2xx 并完成加载时显示工作台。连接中断、加载超时或主文档返回 HTTP 错误时，确认旧进程已停后提供原处重试。页内按钮仅在本地状态页主框架与壳记录的操作一致时生效。

状态页头部展示随包暂存的 256px 专用小原形象（常态 `brand/xiaoyuan.png`，失败态 `brand/xiaoyuan-failed.png`；加载异常时单次退回 `brand/tray.png`）。失败态默认首屏只展示形象、标题、一句话原因摘要与操作行（随当前状态显示的主操作按钮、仅在可定位 IAM 目标时显示的「一键诊断」次按钮、文字型「复制诊断信息」按钮）；错误码、安装器原因与处理建议、日志路径及平台托盘指引收起于默认折叠的「查看详细信息」（`<details id="more">`）中。首屏摘要对应当前可用的重试、安装更新或复制诊断操作。强制更新检查期间显示等待提示，下载期间显示进度。

「一键诊断」由页面发出 `#heluo-diagnose` 信号，入口仅在员工包通过完整性校验、安装器返回 `IAM_DISCOVERY_FAILED` 且结论中提供有效 `http(s)` 地址时开放。主进程使用安装器报告的 Discovery 地址，依次执行**域名解析 → 端口连通 → IAM 服务响应**，各步的等待上限为 3、5、5 秒。Discovery 请求拒绝重定向。配置端点直接返回 HTTP 2xx，响应体不超过 256 KiB 且含 `issuer` 时判为通过。按实际读取的字节计量，超出上限即取消读取。HTTP 请求失败、响应体读取超时和收到异常响应分别提示。任一步失败即跳过后续检测。每次加载的失败页独立串行触发诊断，结果经 `window.__heluoSetDiagnosis` 回传仍在显示的发起页，并记入 `first-run.log`。页面不显示本机服务进程的输出尾部。

「复制诊断信息」复制页面所示错误码、原因、处理建议、日志路径与平台。发起诊断时清除上一轮结论，收到当次结果后才附上三项检测结论与建议。系统拒绝剪贴板写入时，页面聚焦并全选只读诊断文本。结果返回后刷新已打开的诊断文本，焦点仍在文本框时重新全选。macOS 提示按 ⌘C，其他平台提示按 Ctrl+C。

日志条目按停下的是哪一步区分：企业配置（安装器）停下时是安装器的结论（「企业配置初始化：失败」）；本机服务启动失败时是服务自己的记录（「应用未能启动」），不论首启是否刚刚完成。

## 9. 可观测性

启用[桌面数据采集](../client-data-collection.md)的员工包在资产校验成功后启用后台队列。壳只与自有 profile 的子进程通信，ES 密钥只在 Host 读取。工作台未启动时，已有应用事件留在队列等待恢复。关闭采集不改变本节日志与故障恢复行为。

| 事件 | 字段 | 去向 | 保留 |
|---|---|---|---|
| 启动 | 应用版本、平台、窗口外观（`traffic-lights`、`caption` 或 `system`）、内置 DSH 版本；Electron、Node 与处理器架构另由入口记一行 | 事件日志 | 最近 7 天 |
| 再次启动与被拒的第二份实例 | — | 事件日志 | 同上 |
| 首启结论 | 是否执行（开始一行带员工包版本）、安装器的退出码、结论与各步耗时；首启日志的完整条目另记壳侧阶段耗时（员工包校验、准备、安装器总时长、收尾） | 事件日志；安装器的结论、回显、警告与各步耗时及壳侧耗时在首启日志 | 同上 |
| 状态迁移 | 阶段、错误码 | 事件日志 | 同上 |
| 启动耗时 | 每次启动在工作台页面加载完成或失败后一行 `startup.timing`：结论、自开始启动起的总时长（`bootMs`），窗口首次显示的时刻（`windowReadyMs`，自主进程运行时的计时起点起），登录 shell 环境的来源（`envSource`：`cache` 用留存答案、`live` 本次询问、`fallback` 沿用图形进程环境；Windows 没有登录 shell，不记），以及登录 shell 环境、员工包校验（`assetsVerifyMs`）、首启、profile 核对、更新检查、本机服务启动与页面加载各阶段实际发生的时长（毫秒，未发生的不记；员工包校验复用启动内的单飞结果，只在真正读取并核对文件时计时）；安装器的分步耗时随首启结论（`first-run.done`）和启动失败的错误明细（`shell.failure`）记录；安装器内部的 `zoneplan`、`prepare`、`xiaoyuan`、`zone`、`finish` 等阶段与壳侧 `assets`/`prepare`/`installer`/`finish` 阶段一并用于把首启时间对到具体步骤 | 事件日志；安装器分步耗时另随完整结论写入首启日志 | 同上 |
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

## 10. 测试矩阵

| 层级 | 覆盖 | 命令 |
|---|---|---|
| 单元 | 状态机的全部迁移、重复启动与重复停止、超时、端口占用、失败裁定前读完输出与裁定的界限、两路输出尾部的保留与脱敏；launch URL 解析；导航与权限判定；环境合并与净化；子命令执行；入口把载荷的 Node 与 pnpm 交给 dsh；入口声明的 profile 名、固定端口与启动参数（独占 profile、窗口的源跨启动不变）；失败结论的提取、日志条目（含本机服务输出的界限与脱敏）与状态页参数；首启日志的体积上限与轮转（含轮转做不成时条目照写、陌生文件不动、非法上限回落默认）；状态页只以文本显示明细，不显示本机服务的输出；企业资产校验；安装器能力探测（三种声明形态、按能力传参、能力缺失的结论）；store 探测（成功、失败回落、末行解析）；关窗与退出判定；窗口外观判定与注入样式（各平台的拖拽区、macOS 侧栏避让、窗口顶边拖拽带与侧栏避让区拖拽带的规则且只属于 macOS、Windows 顶栏右侧留空及其下限与回退）；事件日志（行格式与级别、按天分文件、限期删除且只删自己的文件、跨天自动再清理一次、单日体积上限与轮转、过期日期连带删除轮转副本、目录被删后重建、地址与令牌的清洗、名字像密钥的字段、进程级异常的捕获）；运行时把每次请求退出与观察到的退出报出来；渲染进程健康状态机的 clean-exit 忽略、滑动窗口计数、退避与熔断、重置、无响应宽限与继续等待，状态页的 CSP 与减弱动效静态约束 | `node --test services/forge-desktop/test` |
| 遗留进程租约与回收 | `src/runtime-pid.mjs`：租约原子读写与权限、损坏记录忽略、命令行归属判定正反例（终端 `dsh web`、第三方端口占用者、PID 复用后命令行不符均不匹配）。`src/orphan-reclaim.mjs`：租约核验（无租约、进程已退出、PID 复用、归属匹配）、SIGTERM 宽限后升级 SIGKILL 与超时、非本应用进程与壳自身进程号绝不发送信号、Linux 的 `ss` 回退、Windows 经 Win32_Process 的命令行与可执行文件双重核验及 `taskkill` 进程树回收。装配层：租约随本机服务启动与退出写入删除、冲突时按端口回收一次并自动重试一次、第三方占用不重试并留在状态页、核验失败不阻塞启动 | `node --test services/forge-desktop/test` |
| 载荷暂存 | `scripts/stage-primary-runtime.mjs`：布局、逐归档摘要、有界重试、台账防篡改、外平台原生包与上游测试目录的裁剪、Windows/macOS/Linux 解释器非运行目录与 Tcl/Tk/测试扩展文件的裁剪（删除前逐个核对是目录或普通文件，缺一个或有一个名不符实即停，一个都不删）、全平台 `site-packages` 开发用件（`.h/.hpp/.pyi/.lib/.pxd/.pxi/.pyx`）及预编译字节码缓存（`__pycache__`）裁剪与 `RECORD` 同步、许可与声明文件的删除与 wheel `RECORD` 的同步、`--stdlib-archive` 的标准库归档（位置取自解释器的 `sys.path`，规范化符号链接路径后与载荷根目录核对，整包进归档，模块旁带按源码哈希校验的字节码，读回核对无误才撤散装文件）、冒烟只写副本并核对已裁项、归档里的导入与两个时区下的字节码 | `node --test tests/stage-primary-runtime.test.mjs tests/zip-archive.test.mjs` |
| 闭包与归档 | `scripts/stage-desktop-payload.mjs`：嵌套依赖去重（无根副本的上提、与上层同版本的删除、一方包各自嵌着的同版本依赖合并——合并后每个依赖方解析到的版本不变，作用域内有谁声明的不是这个精确版本、或这个依赖自己声明了依赖，就不合并）；Office 引擎只留目标的一个（有原生留原生、没有留 WASM、声明的引擎缺失即拒绝暂存）。员工包携带企业 CLI 启动器时，暂存阶段只保留当前桌面目标平台的二进制，删除其余平台二进制及空目录并同步更新暂存 `employee-manifest.json` 与 `SHA256SUMS`，再按 fail-closed 复验且不修改源员工包。`scripts/lib/desktop-payload.mjs`：规则与 electron-builder 自己的匹配器、遍历器逐项对照（第三方包不论嵌在哪一层）。变异证明：去掉合并、去掉精确版本检查、让声明了依赖的包也被合并、去掉引擎裁剪的接线、拒绝或清单读取保护、恢复旧的第三方判定、保留 npm 锁文件、去掉过滤器锚点，各有用例失败。`scripts/lib/desktop-archive.mjs`：归档与暂存树逐文件核对 | `node --test tests/stage-desktop-payload.test.mjs tests/build-desktop-installer.test.mjs tests/desktop-archive.test.mjs` |
| 运行层 | 内置运行时到达 agent：注册、可见、首次调用后载荷在哪里（Windows 原地使用、其他平台安装到 Harness home）、技能指向、agent 的 shell 运行；带基线对照。`--app` 以打出来的应用包为准 | `node scripts/probe/run-primary-runtime-probe.mjs --resources <暂存目录>` 或 `--app <.app>` |
| 装配 | 以接口对象替代 Electron：单实例、首启失败不进入工作区、导航与权限处理器的接线、关窗隐藏、退出不确认且先停子进程、macOS 设置中文应用菜单且 Windows/Linux 有托盘时不设窗口菜单栏；内容视图铺满窗口与注入样式、全屏与尺寸跟随、键盘焦点归属、更新浮层的托盘与快捷键两个入口；事件日志的接线（从启动到退出的整段顺序、失败只带错误码、页面报错与渲染进程消失、企业登录结果、外部链接只记 origin、托盘的日志入口）；托盘首行版本与运行状态摘要及图标提示的随状态同步；工作台崩溃的两次自动重载与第 3 次熔断、状态页「重新加载工作台」在存活服务上只重载页面、服务退出后重载转入启动重试、无响应宽限与「继续等待」重新计时、后台无响应在窗口回焦时提示、提示期间恢复不再动作、加载期间崩溃不升级为致命失败、更新期间崩溃在更新结束后恢复、状态页自身只重载一次。对 17 处关键规则逐一变异，均有用例失败。装配用例按领域分在 `shell*.test.mjs`：端到端在 `shell.test.mjs`，Electron 替身与夹具在 `test/helpers/fake-electron.mjs` | `node --test services/forge-desktop/test/shell*.test.mjs` |
| 主窗口几何持久化 | 纯模块与装配回归：首次默认、正常恢复、负坐标副屏、拔屏归位、副屏宽于主屏不缩水、横跨双屏按最大交集选屏且不依赖显示器枚举顺序、DPI 缩小裁剪、最大化恢复与只更新标记、启动回退/裁剪不覆盖原偏好、最小化拔屏不落占位几何、归位最小宽高、损坏与不可读记录受控错误码、原子写入。真实 Electron 的 `unmaximize` 时序、最大化拔屏与 Windows `renameSync` 覆盖语义待目标机验收 | `node --test services/forge-desktop/test/window-state.test.mjs services/forge-desktop/test/shell-window-state.test.mjs` |
| 统一菜单命令模型与跨平台入口 | 纯模块单测（`desktop-commands.test.mjs`）：版本格式化统一、「设置…」跨界面共享谓词、更新槽位跨菜单/托盘同步、无托盘「帮助」菜单投影、各界面修订键稳定性、显式版本化设置契约脚本（零 DOM 选择器）；装配回归（`shell-window-tray.test.mjs`）：macOS 应用菜单随状态页/工作台/崩溃恢复同步（含无托盘）、Windows/Linux 托盘设置与关于入口及无托盘「帮助」菜单兜底、过期菜单项拒绝（`menu.command-rejected`）、异步对话框失败兜底（`menu.command-failed`）、设置契约失败与非受信源拦截（`menu.settings-open-failed` 与弹窗提示）、非浮层活跃更新项同步；启动器契约单测（`client-launcher.test.mjs`）：`window.__heluoDesktopCommand`（v1）冻结注册、调用与卸载清理 | `node --test services/forge-desktop/test/desktop-commands.test.mjs services/forge-desktop/test/shell-window-tray.test.mjs packages/forge-core-iam/test/client-launcher.test.mjs` |
| 桌面原生交互 | 纯模块与装配回归：中文右键菜单（编辑区/选区/外链/同源/blocked 协议/空白无菜单、生产无「检查元素」、仅 `HELUO_DESKTOP_DEVTOOLS=1` 开放）、缩放边界与步进 `[0.8, 1.5]`、平台修饰键识别、偏好原子读写与 0600/损坏回退、开机自启默认开启与失败回滚、Linux XDG 自启条目生成与删除、`--hidden` 日常静默与首启/失败显窗、全局热键默认关闭/切换/冲突降级/退出 `unregisterAll` | `node --test services/forge-desktop/test/native-ux.test.mjs services/forge-desktop/test/preferences.test.mjs services/forge-desktop/test/shell-native-ux.test.mjs`。三平台登录项、托盘、右键与全局热键的目标机表现待验证（§12） |
| 集成 | Electron 44.7.0 自承载内嵌 dsh，窗口渲染 | 以下冒烟均在壳改用独占 profile `heluo-desktop` 与固定端口之前取得（`--profile web` 与默认端口 3080），新形态尚无真机证据。部分执行（2026-11-24 mac 本机：`--dir` 构建、单实例、首启装入企业插件、内嵌 dsh 回环 `127.0.0.1` 监听、sandbox 渲染进程；IAM 登录止步企业网络边界。2026-11-25 mac 本机：PATH 上没有 node、npm、pnpm 时，首启经随包 pnpm 装入企业插件并进入工作区；同一条件下不带随包 pnpm 的构建停在 `FIRST_RUN_FAILED`。2026-11-25 mac 本机深色外观，无边框窗口（预写首启标记，内容是未装载企业插件的 web 界面）：标题栏与内容视图各就其位，工作区页面无桥接、无宿主标记；关闭、最小化、缩放三个按钮经桥接生效，最大化与失焦状态推送到标题栏，全屏收起并恢复标题栏，第二份实例把隐藏或最小化的窗口调回；标题栏的偏移、间距与颜色与系统原生逐像素核对一致。2026-11-26 mac 本机同一构建：以主进程报出的窗口事实为准，全屏往返、最大化与焦点状态变化时标题栏与内容页的表现逐项一致，启动在页面上确认桥接已注入。2026-11-26 mac 本机，装载企业插件后的窗口：载荷按台账重新暂存（dsh 0.2.2-rc.5），隔离 profile 装入从 HEAD 构建的企业插件并接仓库测试用的模拟 IdP（同 `scripts/probe/run-iam-local-uat.sh` 的做法），壳以沙箱 `HOME` 承载该 profile——工作区先显示企业服务初始化向导，经系统浏览器完成模拟登录后显示企业账号已认证；工作区页面仍无桥接、无宿主标记，标题栏与内容各就其位，壳无报错，开发者本机的真实凭据库、DSH 目录与应用数据未被触碰（运行前后指纹一致）。2026-11-26 mac 本机，经壳首启装载企业插件的完整路径：用制包工具从 HEAD 造一份配置指向仓库模拟 IAM 与网关（`scripts/probe/mock-iam-gateway.mjs`）的合成员工包，壳在沙箱 `HOME` 与全新的用户数据目录里首启——状态页显示初始化中，安装器经壳的内嵌入口与随包 pnpm 执行 `dsh plugin --profile web add` 并核验通过，客户端密钥写入沙箱内的凭据库、交付目录内的明文密钥被删除，首启标记写出，15 秒内进入工作区并显示企业服务初始化向导；向导三步走完（经系统浏览器登录模拟企业账号、保存合成网关凭证并取得企业模型、完成），缩放、全屏与焦点状态以主进程报出的窗口事实核对一致，壳全程无报错，开发者本机的真实数据未被触碰。未验：真实企业 IAM 与网关；带品牌配置的员工包（合成包不含品牌配置，应用内回退上游默认品牌）；拖动（自动化没有系统鼠标事件权限）；浅色外观与原生对照；Windows 全部。2026-11-26 mac 本机：带内置运行时的 `--dir` 构建，包内载荷经企业底座包到达 standard preset 的 agent，别名链接与文件摘要与暂存一致。2026-11-27 mac 本机（dsh 0.2.2-rc.5，归档布局，`--dir` 构建未签名，45 秒）：暂存资源 100,657 个文件中 63,184 个被规则裁掉，运行时闭包 32,238 个文件收进 `app.asar` 一个文件（约 457 MiB），838 个交给操作系统的文件与目录解包在 `app.asar.unpacked`，其余 5,235 个原样随包；`.app` 实际 5,273 个文件（归档布局前约 3.75 万）；构建在 afterPack 将归档与暂存树逐文件核对通过（421 个依赖清单缺少 electron-builder 移除的元数据字段，其余逐字节一致），结论进构建摘要。运行层以打出来的应用包为准（探针 `--app`，覆盖层模式 34/34、`--bundle` 模式 38/38）：既有 14 项照常通过（dsh 自归档内经壳入口启动、随包 pnpm 安装企业底座包、载荷安装到 Harness home、内置 Python 跑 Office 库）；归档布局 10 项通过——物理路径层先于 dsh 链接装好，解包树里 7 个本目标插件库全部经归档路径加载，dsh 把 ripgrep 解析到归档之外且两个路径都能运行，node-pty 的 helper 在归档之外且终端起了一个真实 pty（exit 0），Office 引擎包被解析到归档之外并把 docx 真转成 PDF（`%PDF` 头）。反向：把壳入口的物理路径层安装去掉重建后，上述 34 项中恰两项失败（层不在位；按归档路径拉起 ripgrep 报 ENOTDIR），其余照常——与静态结论一致：0.2.2-rc.5 的已知引擎各自处理归档，该层为其余调用兜底而非它们的前提）。2026-11-28 mac 本机（dsh 0.2.2-rc.5，闭包收敛后的归档布局，`--dir` 构建未签名，22.5 秒）：暂存把 68 个一方包各自嵌着的 `zod@4.6.6` 合并为 `@deepseek-ai/node_modules/zod` 一份（根上的 `zod@4.6.7` 留给 5 个按范围依赖它的第三方包），闭包只留 `libreoffice-kit-darwin-arm64` 一个 Office 引擎；运行时闭包 14,670 个文件、152.5 MiB 收进 `app.asar`（约 156 MiB，此前约 457 MiB），832 个解包，`.app` 共 5,267 个文件；构建在 afterPack 将归档与暂存树逐文件核对通过（353 个依赖清单缺少 electron-builder 移除的元数据字段）。运行层探针 `--app` 34/34、`--resources` 23/23：既有各项照常，Office 引擎包被解析到归档之外并把 docx 转成 PDF。Windows x64 闭包的离线对账（macOS 上由同一套暂存脚本配合 npm `--os=win32 --cpu=x64` 选出依赖树，不执行安装脚本，不是 Windows 上的构建）：进归档的闭包由 CI v0.1.21 的 31,834 个文件、443.6 MiB 降到 14,585 个、151.7 MiB（67 份 `zod@4.6.6` 合并为一份，`libreoffice-kit-wasm` 去除），67 个一方包仍解析 `4.6.6`、5 个第三方包仍解析 `4.6.7`；这部分同参数 7z 压缩后由 53.2 MiB 降到 23.0 MiB。2026-11-29 macOS 本机，NSIS 3.04（electron-builder 钉住摘要的那一份）：玩具宏证明先取消定义再重定义之后，展开的是重定义的版本；electron-builder 的真实 `extractAppPackage.nsh` 加本仓的覆盖宏编译通过，把覆盖宏里的插件调用拼错即在该宏内报错。连同 electron-builder 的 `common.nsh` 在内的真实模板链里，带计数函数的完整脚本编译通过；缺少文件数常量（NSIS 对未定义的常量只给警告，所以宏里加了编译期的拒绝）、缺少计数函数、插件调用或比较行拼错，编译一律失败。以 `file:` URL 形式的 `--import` 带着预加载启动真实的 electron-builder 命令行正常（没有组装 NSIS 脚本时不写回执），入口不是 electron-builder 时以 `INSTALLER_EXTRACTION_NOT_REDIRECTED` 退出。未验：Windows 与 Linux 的构建、安装与运行（本机没有 wine 与 Windows，既装不出也装不了安装包）；安装耗时的实际降幅 |
| Windows 安装器 | `scripts/lib/desktop-nsis-direct-extract.mjs`：覆盖宏落在定义它的 include 之后、展开它的调用之前，将随包 `7za.exe` 释放到 `$PLUGINSDIR\heluo-7za.exe` 并通过 `nsExec::ExecToStack` 直接解压到 `$INSTDIR`（加 `-y -bd -bb0`）；解压失败先等待 1 秒自动重试，首次尝试加 3 次自动重试后仍失败时弹出 `MB_RETRYCANCEL`，显示退出码与输出 `[$R0] $R1`，静默模式按 `/SD IDCANCEL` 以退出码 2 退出，用户选择重试则等待 500 毫秒后重新解压；随后校验退出码为 `"0"` 及两个关键文件在盘上，缺失时提示两个预期文件路径并以退出码 2 退出；缺少 `HELUO_SEVENZIP_PATH` 编译期拒绝；并改写 `include/installer.nsh` 副本去掉向 `$LOCALAPPDATA` 复制安装器自身的步骤；升级安装时在旧卸载器之前把旧安装目录的顶层条目以目录级改名搬到同级 `<安装目录>.heluo-old`（保留旧卸载器本身与应用可执行文件在原处，使旧卸载器仍可启动并保留快捷方式判定），任一次改名失败即把已搬条目搬回并回退到原有卸载流程；旧卸载器退出后在新解压完成、回执写好之后再以隐藏的分离进程删除旧树，下一次安装开头清扫残留。进程检测以 `customCheckAppRunning` 先用进程内 `nsProcess` 判断应用是否在运行，不在运行时不启动 `cmd`、`tasklist`、`find`；检测到旧安装记录或 `--updated` 时按升级处理，不再弹出「应用正在运行」提示，先等待短暂自行退出，再以带当前用户过滤的 `taskkill.exe` 优雅关闭、兜底强制结束，只有确认当前用户实例仍在时才回退 `tasklist` 复核；首次安装仍提示用户，提示与等待耗时记入回执；卸载器保留原有交互确认。固定睡眠改为有上限的短间隔轮询。在安装段为总耗时、进程检测、旧卸载器执行、旧归档搬运与恢复、目录搬移、残留清扫、写归档（重定义 `x64_app_files` / `arm64_app_files` / `ia32_app_files` 包住各自的 `File`）、每次解压尝试、写卸载器（包住 helpers 的写卸载器 `File`）与文件安装阶段计时；成功路径回执延至段尾（`!macro doStartApp` 之前、注册表与快捷方式之后）写出并随后调度旧树清理，解压失败与关键文件缺失路径仍在退出前写脱敏的 `install-timing.json`。钉住的 electron-builder 模板缺任一锚点或重复都点名文件（变异证明）；脚本改写只换那一行，未识别的脚本或空 `7za.exe` 路径不落盘，副本目录的路径原样写入脚本（名字里的 `$` 不当作替换标记）；真实模板与真实安装脚本的改写；预加载在真实 electron-builder 上装一层并解析 `win/x64/7za.exe`。`scripts/build-desktop-installer.mjs`：Windows 目标使用 `compression: 'normal'`，以 `file:` URL 预加载（按 Windows 目标算出的参数真实启动一个 Node）、钉住 BCJ 并核对回执；`services/forge-desktop/test/install-environment.test.mjs` 覆盖磁盘类型与杀软探测的解析、清洗与失败回落 | `node --test tests/build-desktop-installer.test.mjs services/forge-desktop/test/install-environment.test.mjs` |
| 旧版底座 profile 迁移与首启重置恢复 | `services/forge-desktop/test/first-run.test.mjs`：`hasRetiredEnterpriseProfile` 识别仅含前代 `@heluo/forge-enterprise` 的 profile（依赖或 bundles 声明，含当前底座记录、损坏 JSON、缺失目录时不归档）；`shell-profile-reset.test.mjs`：前代 profile 自动归档重建、`PNPM_VERSION_UNVERIFIED` / `PROFILE_INVALID` 在已有 profile 时提供 `reset-setup`、重置后恢复及连续 2 次重置熔断、无目录时保持 `retry-setup`；`diagnostic.test.mjs`：状态页对应标题与按钮；`tests/init-enterprise-plugin.test.mjs`：`verifyFoundationPnpm` 失败原因带退出码、stderr 尾部或实际输出/输出为空；`tests/build-desktop-installer.test.mjs`：直解宏自动重试次数、`IDRETRY` 标签、`MB_RETRYCANCEL` 退出码与输出透传、静默取消及缺失文件路径提示断言 | `node --test services/forge-desktop/test/first-run.test.mjs services/forge-desktop/test/shell-profile-reset.test.mjs services/forge-desktop/test/diagnostic.test.mjs tests/init-enterprise-plugin.test.mjs tests/build-desktop-installer.test.mjs` |
| Windows 桌面安装与恢复 | Windows 11 虚拟机（2026-12-05）：用仓库锁定的 NSIS 3.0.4.1 编译实际使用的归档暂存和恢复宏，使用隔离载荷验收首装、同版重装、覆盖升级、解压失败后重试以及归档复制中断后重试；逐字节核对旧归档和原路径。针对自定义安装目录，复测旧安装登记消失后重跑、`resources` 内和 EXE 相邻两种布局、同名冲突保留旧归档。Windows Node 24.21.0 回归覆盖 Discovery 暂不可达、凭据预置续跑与历史归档回退 | 正式员工 EXE 的端到端运行和真实企业 IAM 待验 |
| 契约 | 壳的 profile 名是安装器接受的自定义名；profile 缺失时安装器经壳的入口从 web 模板创建它；壳传的参数即安装器声明的能力、安装器解析的参数（随包 pnpm、profile 所有权、store 声明）；受管契约 v1 在首个包操作前核验工具链及已知 store，不一致不清空；历史兼容路径才允许显式授权后的清理重试 | `node --test tests/desktop-shell-contract.test.mjs` |
| 状态页原地重试与复制 | 2026-12-02 本机隔离 Electron 44.7.0，macOS 主框架连续两次点击工作台重试，第二次进入合成工作台。浏览器拒绝剪贴板写入时，完整诊断摘要被选中且获得焦点。另在工作台导航早于、晚于状态页完成的两种时序中，真实回环拒绝连接均只触发一次停机，点击重试后在原窗口打开合成工作台 | 此项只验证本地状态页与壳的交互。成品包、实际工作台冷启动和目标平台验收见 [PLAN-033 §7](../../plans/2026-12-01-app-launch-journey-and-ux-upgrade.md#7-phase-3-演进与双端真机验收计划issue-585) |
| 剪贴板权限 | 2026-12-05 在 macOS arm64 隔离 Electron 44.7.0 复现写入被拒。Linux arm64 隔离 X11 环境中，用同版本 Electron、合成工作台及 DSH 0.2.2-rc.5 的剪贴板函数复测，修复后外部进程可粘贴版本号、消息和实际状态页的诊断文本。同源子框架写入及工作台读取均被拒绝。装配用例还覆盖其他视图、非信任来源、加载前、退出中及独立企业登录会话 | `node --test services/forge-desktop/test/shell*.test.mjs services/forge-desktop/test/policy.test.mjs`。正式员工包按 [issue #693](https://github.com/hrygo/heluo-forge/issues/693) 验收 |
| 壳内登录会话保留与受信打开 | 回归用例覆盖：导航判定（精确 origin、回调的 origin 加路径、无通配、片段规则）；策略读取（开关只认字面 `true`、两项登记整体判定、通配主机名拒绝、与 HTTP 策略互不影响）；分区的会话级守卫按 web contents 分派、无守卫的请求拒绝、下载与本地子资源拒绝；宿主状态推送流的解析、重开与停止，以及登出、主体变化、客户端认证变化触发释放而令牌过期不触发；受信打开的判定顺序、受信窗口的工具栏与导航约束、命中回调自动关窗、会话释放时全部窗口结束；底座的发送前判定、拒绝码映射、超时与断连；两端经替身 IPC 句柄连通的往返，以及通道名与拒绝码清单的两处声明一致。目标机验收见 [issue #907](https://github.com/hrygo/heluo-forge/issues/907) | `node --test services/forge-desktop/test/trusted-open.test.mjs services/forge-desktop/test/shell-trusted-open.test.mjs packages/forge-core-iam/test/desktop-channel.test.mjs tests/trusted-open-channel.test.mjs` |
| 启动进度与命令行工具 | 回归用例覆盖首次和日常启动静默登记、连接公司登录服务失败、安装包不完整、主动修复的结果与三平台复制命令、登记锁被占用时首启继续并在首启日志留下锁与属主，以及首启完成或失败时维持窗口的隐藏、最小化或后台状态 | `node --test services/forge-desktop/test/shell*.test.mjs services/forge-desktop/test/diagnostic.test.mjs`。成品安装包按 [PLAN-036 §7](../../plans/2026-12-04-iam-cli-distribution.md#7-产品验收) 验收 |
| 启动链路并行与耗时 | 回归用例覆盖：开窗时发起的更新检查与 profile 核对并行，30 秒内的开窗答案就是启动的那一次、更旧的不作数；首启后只核对一次并保留到工作台门禁，启动以任何方式停下都结束没取走的核对；缺失或陈旧命令行登记先于工作台发布，已一致登记只并行暴露 PATH 且不改写登记文件，首启 `deferCli` 在返回前发布登记、PATH 暴露与工作台并行，`retryFirstRun` 同样先发布；登录 shell 只按交互式登录读取、每次尝试有上限；安装器 Discovery 预取（写包期间发出、演练与预检拒绝不访问网络、失败同口径）、宿主版本与有效配置两条核验并行，以及分步耗时在成功与失败两条首启日志和 `startup.timing` 一行中的形状与位置；员工包异步校验与同步校验对完好、缺件、改字节、符号链接、已消费密钥与小原归档各情形的结论和问题列表一致，日常启动只校验一次并记录 `assetsVerifyMs`，并发、重复、重置与强制刷新各自复用或重新校验，重试首启与主动命令行修复会重新校验。去掉答案时效与启动自行结束核对两处，各有用例失败 | `node --test services/forge-desktop/test/asset-verifier.test.mjs services/forge-desktop/test/shell*.test.mjs services/forge-desktop/test/diagnostic.test.mjs services/forge-desktop/test/first-run.test.mjs services/forge-desktop/test/policy.test.mjs tests/init-enterprise-plugin.test.mjs tests/desktop-shell-contract.test.mjs`。目标终端上的实际耗时尚无前后对照，见 §12 |
| 登录 shell 环境缓存与按需加载 | 回归用例覆盖：差量只含登录 shell 新增或改写的变量，上一次启动带进 GUI 环境的值不被回放；首次询问并留存，再次命中且不询问，子进程环境与实时询问一致；留存文件带标记且不含任何明文，缓存与密钥仅所有者可读写；启动文件被写、被 touch 或新出现即失效，同名不同路径的 shell、另一主目录、`ZDOTDIR` 另指也失效；超过一天或时钟倒退即失效；截短、改一字节、换文件、密钥丢失、不整或不配均不采用；强制询问的答案照旧留存；重新询问没有结果、被取消或跨启动文件变更时留存答案不动；其他 shell 每次询问且不留存；缓存目录不可写时照常获得环境；Windows 不询问不留存。开窗前解析的模块不含按需加载的五个模块，任一改回静态导入即被拒（变异证明）。`envSource` 与 `windowReadyMs` 进入 `startup.timing`；用了留存答案的启动在工作台加载后延迟询问一次，本次问过的不再问，离开时丢弃；重新询问单飞；托盘修复重新询问并用其答案，启动时的例行登记不动；登录模块首次被请求时才加载，加载期间两次请求只开一个窗口，加载期间取消则不开，加载失败只记一行且下一次请求重新加载。逐条改坏上述 22 处规则，各有用例失败 | `node --test services/forge-desktop/test`。2026-12-09 本机探针（macOS arm64，Node 24.21.0 与 Electron 44.7.0，未打包运行）：合成主目录下命中路径约 0.08ms；开窗前的静态导入整图由约 6.5ms 降到约 3.3ms（暖盘缓存）。这不是目标终端上成品包的对照，见 §12 |
| 升级下载、浮层与安装交接 | 离线用例覆盖前台提示、焦点、跨重启延后、下载重试、平台动作、安装取消与失败恢复、按目标版本与工作台就绪确认结果，以及强制更新保持拦截。下载部分：区间合并后逐字节重建与逐块取一致、4 路并发与单块重试、取块超过整包 85% 时改取整包、不支持 Range 时回退整包、`.part` 续传（`Range` 与 `If-Range`、`206` 与 `Content-Range` 核对、被拒后整包重取、续传后 SHA-512 不符再取一次）、取消与退出应用结束下载、磁盘不足时清除续传文件、进度的 200 毫秒节流与速率、更新摘要的长度与标记限制且不影响验签；浮层与状态页的进度文本、未知长度、越界数值与只传数字；状态页加载完成后补报、页面未加载完不推送、系统进度条按平台处理。变异证明：更新器 33 处、控制器接线与浮层和状态页 51 处逐一变异，各有用例失败。暂存用例逐字节核对随包浮层页面 | `node --test services/forge-desktop/test/*.test.mjs tests/stage-desktop-payload.test.mjs`。目标内网更新源上的进度、续传与差分取块，以及目标制品及系统安装界面，按 §11.1 验收 |
| 首装中退出与再次启动 | 2026-12-02 本机 macOS、Electron 44.7.0，两个真实应用进程共用隔离用户目录。合成安装子进程运行时请求退出，窗口显示「配置正在收尾」。超过 5 秒后再次启动，原窗口恢复可见，只有一次安装写入，首启标记在退出前落盘 | 本机使用无托盘关窗逻辑、合成安装器与隔离配置。其他操作系统和成品安装包仍待验证 |
| macOS 菜单栏图标 | `mac-arm64` 与 `mac-x64` 暂存 16×16 和 32×32 px 切图。Retina 切图尺寸不符时中止暂存并保留已有输出 | `node --test tests/stage-desktop-payload.test.mjs`。2026-12-02 在本机 macOS arm64 以合成载荷构建 `.app`。包内桌面壳在 Electron 44.7.0 与 2× 显示器上创建菜单栏项，加载两档切图，含系统留白宽 32 pt |
| 窗口、退出与日志（实机） | `scripts/probe/run-desktop-shell-chrome-probe.mjs` 使用真实 Electron 窗口、合成员工包与回环工作台，检查首启准备页、后台完成、原生窗口控制按钮、拖动区域、托盘恢复、日志和退出；macOS 上进程获辅助功能信任时，另以系统鼠标事件双击窗口顶边拖拽带、侧栏避让区与拖拽带下方的页面，并单击两条拖拽带里的按钮 | 2026-12-10，macOS arm64、Electron 44.7.0 通过 35 项（含 2026-12-05 的 27 项）：隐藏准备页后，工作台加载成功且窗口仍收起，托盘可唤回；避让区拖拽带与侧栏同宽，侧栏没有盒子时宽度为 0；顶边拖拽带与侧栏避让区双击后窗口缩放，再次双击回到原尺寸，拖拽带以下的双击到达页面、窗口不变，两条拖拽带里的按钮单击仍到达页面。同一探针在未含两条拖拽带的基线上为 30/35，失败的是 4 项缩放与还原和拖拽带宽度；进程未获信任时 7 项鼠标事实标为未询问，其余 28 项通过。同日在隔离的 DSH Web 0.2.1-rc.3 页面（未装企业插件，版本早于锁定的 0.2.2-rc.5）上，注入前双击只在主区域 `header` 缩放，侧栏上方 280 像素双击无动作，「自动化任务」页的整条顶部没有拖拽区；注入后首页三处、「自动化任务」页两处与侧栏折叠后的避让区，双击均缩放并还原，页面各元素位置逐行不变，侧栏折叠后避让区拖拽带随之为 56 像素宽。Windows 与 Linux 的真实窗口、成品包以及实际工作台页面上的窗口控件避让与顶边双击待验证 |
| Computer Use 助手（实机） | 2026-12-15，macOS arm64、Electron 44.11.5、DSH 0.3.0-rc.2 的 `--dir` 构建（未签名）：启用自动电脑操作后，助手从 `app.asar.unpacked` 的 `dsh-cua-macos/native/bin/<hash>` 准备并启动，辅助功能与屏幕录制权限均显示已允许；经打包运行时调用 `cua_run_code`，对 TextEdit 完成应用级辅助功能树读取、全选替换文本并保存，操作后的树仍读到目标文本，保存后「已编辑」标记消失 | 通过同一打包应用执行真实窗口观察与操作。应用授权与工具结果记录见 [issue #978](https://github.com/hrygo/heluo-forge/issues/978)。Windows 与 Linux 的 Computer Use 实机未验 |
| Computer Use 平台准入 | 企业底座 `ui-cua` 行以 `name: '@deepseek-ai/dsh-cua'` 守卫，按 Darwin 主版本 23（macOS 14）与 Windows 11 x64（NT build 22000）求值 `disabled`；边界与变异用例证明去掉版本、架构或非桌面兜底会误开 macOS 13、Windows 10、Windows ARM64 与 Linux | `node --test packages/forge-enterprise-bundle/test/bundle-patch.test.mjs`。未在 macOS 13、Windows 10、Windows ARM64 与银河麒麟的真实界面复测；Windows 11 x64 的 CUA 成品包实机验收仍待目标机 |
| openKylin 兼容性 | 2026-12-04，源码 `a3be4c38` 在 openKylin 镜像通过 x64、arm64 的 SQLite 兼容检查 | [x64 运行](https://github.com/hrygo/heluo-forge/actions/runs/47228670912) · [arm64 运行](https://github.com/hrygo/heluo-forge/actions/runs/47228670537) |
| 员工包端到端 | 三平台成品安装、企业首启、托盘与退出 | 待执行（计划 G2、G3、G4）。企业更新源见 §11.1 |
| Computer Use 应用投屏实时预览降级 | 企业底座停用 `app-cast`（`@deepseek-ai/dsh-app-cast`，带 name 守卫）：该行不再向 `cuaPreviewPreference` 注册，Computer use 权限页的「显示实时预览」开关随之移除；不改 `ui-cua` 的用户配置，不禁用 `frame-forwarding` 与 `cua-animations`，核心 CUA 不依赖预览链路 | `node --test packages/forge-enterprise-bundle/test/bundle-patch.test.mjs`。证据为上游 README／源码、补丁形态与变异用例；未在 Forge 成品包界面复测开关已移除，也未做投屏实机验收 |

| 工作区宿主重启桥 | 仅从已信任工作区主框架的 `#heluo-restart-host` 页内锚点触发；状态页、非主框架、非受信来源、退出/更新/首启交错拒绝；停止旧宿主后经既有重试启动新进程并重新加载工作区，窗口保有 | `services/forge-desktop/test/shell-workspace.test.mjs`（Linux 与 Windows 模式双跑，离线替身，不是真机 Electron 验证） |

## 11. 打包、升级与回退

| 项 | 值 | 用途 |
|---|---|---|
| appId / bundle id | `com.heluo.forge.enterprise` | 应用唯一标识与 macOS `CFBundleIdentifier` |
| Windows 升级 GUID | `3fa730a8-e95c-45dc-9724-c525f3654136` | NSIS 升级识别 |
| productName | `Heluo Forge Enterprise` | 可执行文件、安装目录与 app bundle 名 |
| 可执行文件名 | `heluo-forge-enterprise` | 可执行文件、deb 包名与 `StartupWMClass` |
| 显示名 | 小原 Work（`displayName`）、XiaoYuan Work（`displayNameEn`） | 窗口与托盘、Windows 安装列表及快捷方式和 Linux desktop entry 使用中文，macOS Finder 按语言显示 |

macOS 包的 `Contents/Resources/brand/` 提供 16×16 px 的 `tray.png`，以及带 `@2x` 后缀的 32×32 px Retina 切图。Electron 从同目录加载两个分辨率，菜单栏图像的逻辑尺寸为 16 pt。Windows 与 Linux 的 `tray.png` 使用 256×256 px 切图。暂存按目标平台选取切图，对照品牌 `manifest.json` 校验字节数和 SHA-256，并检查像素尺寸。

NSIS 安装向导由 electron-builder 读取 `productName`。安装器从旧版安装记录读取既有快捷方式名称，并按当前展示名生成新快捷方式。macOS 打包钩子将基础 `CFBundleDisplayName` 设为实际 .app 基名，并用 `InfoPlist.strings` 为英文、简体和繁体中文环境设置 Finder 显示名。旧身份记录缺少英文字段时沿用该记录的中文显示名。展示兼容与验收按[产品品牌与员工体验规范 §5](../../architecture/product-brand-and-employee-experience.md#5-交付兼容与验收)执行。平台实测项见[启动旅程方案 §1.1](../../plans/2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原办公员工入口统一实施方案)。

本模块不是 DSH 插件。清单里的 `engines.dsh` 是仓库检查器对服务清单的要求，取值与内嵌运行时的锁定版一致；对宿主版本的约束由内嵌的锁定版运行时本身承担。清单只在 devDependencies 精确钉 `electron`（`44.11.5`）与 `electron-builder` 两个构建期工具，不声明运行时依赖；仓库的离线检查不安装依赖，用例也不需要它们。构建入口是计划 §4.0 的统一构建：`scripts/stage-desktop-payload.mjs` 按 `runtime-lock.json` 核验并暂存 dsh 与员工包（员工包携带企业 CLI 启动器时，在保持源多平台员工包不变的前提下，桌面暂存副本只保留当前目标平台的启动器二进制，删除其余平台文件与空目录，同步重写暂存 `employee-manifest.json` 与 `SHA256SUMS` 并经 `inspectEmployeePackage` 复验；`first-run.mjs` 同时接受完整四平台员工包与单平台桌面暂存包），闭包在安装后收敛——裁掉外平台 `prebuilds/`；只留目标的一个 Office 引擎，kit 为目标声明了原生引擎就只留原生，否则只留 WASM，声明的引擎缺失即拒绝暂存；留下的原生引擎另去掉发布者随二进制附带的 `sources/`，Windows 布局的引擎再去掉 `program/share` 下只服务图形界面的九个目录（菜单与工具栏定义、设置向导、主题、调色板、iOS 主题定义、分类策略、Glade 与标签模板），Calc 的数字转文本数据保留，影响转换结果的目录不动，清单对不上即拒绝暂存、一个都不删，并在 `resources/THIRD-PARTY-SOURCES.txt` 写明引擎源码所在的 npm 包与目录（引擎是 MPL-2.0 的 LibreOffice 带修改，分发时须告知源码的取得方式）；Windows x64 目标随后将裁剪后的 `libreoffice-kit-win32-x64` 打包为单一归档 `resources/office-engine/libreoffice-kit-win32-x64.tar.zst`（zstd-19）及清单 `resources/office-engine/manifest.json`，并移除 `dsh/node_modules/@deepseek-ai/libreoffice-kit-win32-x64` 散装目录（`afterPack` 逐字节与摘要核对打包后的清单与归档），安装与升级阶段只写入 2 个文件、不落盘 `dsoffice.exe`；运行时由 `embedded-cli.mjs` 仅拦截该包 `package.json` 的解析，首次触发 Office 转换/预览时经跨进程文件锁、磁盘空间预检与 SHA-256 校验原子解压到非漫游目录 `%LOCALAPPDATA%\heluo-forge\office-engine\<engine>-<version>-<sha256[:12]>`，引擎未变时跨版本升级直接复用，真实卸载时由 `desktop-cli-unregister.mjs` 尽力清理缓存；再去除重复依赖：无根副本的嵌套包上提，与上层同版本的嵌套副本删除，一方包各自嵌着的同版本依赖，在它自己不声明任何依赖、且作用域内每个声明它的包都精确声明该版本时，合并为 `@deepseek-ai/node_modules/` 下的一份——合并的依据是清单：不声明任何依赖的包，按清单不从它所在的位置旁边解析任何东西，搬家不改变它加载什么；清单里没有、代码里却去加载的，这一步核对不到——并记入暂存记录；小原插件的 Pulsar SDK 不以散装依赖树随包：`scripts/prepare-pulsar-sdk.mjs` 安装锁定 `pulsar-client` 后，对 `src/pulsar-binding.js` 的 `binary.find()` 与 `src/Client.js` 的证书路径做 fail-closed 锚点检查并改写为固定位置，用仓库依赖 `esbuild` 按运行时依赖图（含 `protobufjs` 与 `long`）打成单个 `node_modules/pulsar-client/index.js`，保留原 `package.json`、目标架构原生库 `lib/binding/pulsar.node`、`src/cert.pem`、上游 `LICENSE`/`NOTICE` 与按实际打入包字节生成的 `THIRD-PARTY-NOTICES.txt`；`scripts/stage-desktop-payload.mjs` 校验该封闭布局（7 个文件、12 个条目，预算 16 条目与 24 MiB）、原生库目标架构与 SHA-256，在暂存记录 `pulsarSdk` 中写出文件数、条目数、字节数与预算，超限拒绝；`afterPack` 逐字节核对 SDK 的全部文件并按整包交付，不把其中的许可文本当作 Electron 自己的文件删除。`scripts/stage-primary-runtime.mjs` 随后按钉住的上游锁暂存内置运行时（pnpm 制品也由它按 `runtime-lock.json` 的同一行核验并随载荷解包），布局取自暂存好的 dsh 闭包，为本机构建时先运行再报告；Windows、macOS 与 Linux（x64/arm64）目标均把解释器带着而载荷用不到的目录与文件留在外面：Windows 裁剪 `tcl`、`include`、`libs`、`Lib/idlelib`、`Lib/lib2to3`、`Lib/turtledemo`、`Lib/tkinter` 与 `DLLs/` 里的 12 个文件（CPython 自带的 9 个测试扩展，以及 `_tkinter.pyd`、`tcl86t.dll`、`tk86t.dll`），macOS 与 Linux 裁剪 `include`、`lib/tcl9`、`lib/tcl9.0`、`lib/tk9.0`、`lib/itcl4.3.8`、`lib/thread3.0.6`、`lib/python3.12/{idlelib,lib2to3,turtledemo,tkinter}` 以及各目标对应的 `libtcl9.0.*`、`libtcl9tk9.0.*` 和 `_tkinter` 扩展（保留 `libpython3.12.*`、`libpython3.so`、Linux `share/terminfo` 与 `config-3.12-*`）；清单里的目录或文件缺失、或名不符实即拒绝暂存，此时一个都不删；`site-packages` 下的头文件、类型桩、导入库、Cython 声明与预编译字节码缓存（`__pycache__`）在全平台裁剪并同步更新对应 wheel 的 `RECORD`；`--stdlib-archive` 让载荷自己的解释器把标准库的纯 Python 打成一个归档——位置取自解释器自己的 `sys.path`（对 `/var -> /private/var` 等符号链接目录规范化后再相对 `dependencies/python` 解析），venv 与 ensurepip 之外的包整包进归档（包里的数据文件随模块，半个包找不到自带的 wheel），每个模块旁带按源码哈希校验的字节码（zipimport 只认源文件旁边的 `xxx.pyc`，也不往归档里写缓存；按时间戳校验的字节码换个时区就失效，每次导入都重新编译），字节码里嵌的文件名固定为模块在标准库里的路径——归档读回、逐项核对无误后才撤散装文件，两次打包字节一致，只在构建机自己的目标上执行，`release-bundle` 的原生构建任务（`build-desktop-macos-arm64`、`build-desktop-windows-x64` 与 `build-desktop-linux-x64-deb`）传入，交叉构建的 `build-desktop-linux-arm64-deb` 保持散装标准库；两份暂存都落在应用目录之内（`services/forge-desktop/.staged/`，git 忽略）——electron-builder 从应用目录起数它匹配的路径，只打包真实位于其内的文件。`scripts/build-desktop-installer.mjs` 从员工包的身份文件生成打包配置：规则在 `scripts/lib/desktop-payload.mjs`，一条规则两种投影（判定函数给核对与摘要，模式给 electron-builder），运行时闭包整棵进归档、规则命中的原生树整目录解包、其余随包；第三方包的开发用件（测试、文档、示例、变更记录、工程配置与 npm 的隐藏锁文件）不进归档，第三方包不论嵌在哪一层——顶层、一方包自己的 `node_modules` 下、或一方包共享后放在作用域的 `node_modules` 下——按同一规则，`@deepseek-ai` 一方包的文档与技能文本照常进归档。许可与声明文件不随包：`scripts/lib/licence-documents.mjs` 按文件名判定，只认文档——`packaging/licenses/__init__.py` 与 `notice.js` 这类代码不动——两个暂存器在暂存阶段删除 dsh 闭包与内置运行时里的许可文档，不分谁的包，wheel 的 RECORD 同步去掉对应的行；品牌、员工包与随包 Pulsar SDK 按清单原样交付，不在此列。electron-builder 的过滤模式不负责这件事：叫得出 `LICENSE` 的模式同样叫得出同名的目录，而它会把被排除的目录整棵剪掉，所以由打包后的核对把关；`scripts/lib/desktop-archive.mjs` 在 afterPack 把归档与暂存树逐文件核对（依赖清单允许缺少 electron-builder 明文移除的元数据字段，其余任何差异即失败），结果进入构建摘要；随后钩子扫一遍归档之外，暂存树里仍有许可文档即构建失败，Electron 自己的 `LICENSES.chromium.html` 与 `LICENSE.electron.txt` 删除并计数。安装包形态与升级语义（异版本先卸载再安装）由计划 §1 与 §4.3 规定。

Linux DEB 的 DSH 依赖按目标 CPU 和 glibc 安装，包括 npm 发布的可选原生包。暂存跳过依赖生命周期脚本，避免在交叉构建时生成构建机架构的二进制。若 DSH 清单声明了启动包，暂存按 Node.js 解析顺序检查启动链找到的原生包、预构建清单与目标 ELF 架构。缺失或不匹配时中止暂存。

Windows 安装器把应用包直接解到安装目录，每个文件只写一次，且不向 `$LOCALAPPDATA` 复制安装器自身（应用的更新器维护安装包缓存）。electron-builder 26 的默认流程先把应用包解到插件目录（`%TEMP%` 下）的一个子目录，再把每个文件从那里复制进安装目录，且默认调用的 `Nsis7z::Extract` 插件为单线程并丢弃返回值。`scripts/lib/desktop-nsis-direct-extract.mjs` 由构建脚本以 `--import` 预加载进 electron-builder 进程，包住组装 NSIS 脚本的方法并将 `installSection.nsh` 与 `include/installer.nsh` 换成副本：前者去掉向 `$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}` 复制 `$EXEPATH` 的宏调用，后者在 include 之后立即重定义解压宏，从 `7zip-bin` 解析出的 Windows 版 `7za.exe`（`HELUO_SEVENZIP_PATH`）释放到 `$PLUGINSDIR\heluo-7za.exe`，以 `nsExec::ExecToStack '"$PLUGINSDIR\heluo-7za.exe" x -y -bd -bb0 "-o$INSTDIR\." "${FILE}"'` 直接解压到安装目录，`7za.exe` 返回非 `"0"` 时先等待 1 秒自动重试至多 3 次（含首次共 4 次尝试）；仍失败时弹出 `MB_RETRYCANCEL` 并显示退出码与输出 `[$R0] $R1`，静默模式 `/SD IDCANCEL` 以退出码 2 退出，用户选择重试则等待 500 毫秒后回到解压循环，选择取消后以退出码 2 退出；成功后再检查退出码为 `"0"` 且应用可执行文件与 `resources\app.asar` 已在盘上，缺失时弹出本地化的失败提示并附上两个预期文件路径，以退出码 2 退出（`-bb0` 关闭逐文件输出，`\.` 防止尾部反斜杠转义引号；`$R0 != "0"` 按字符串比较，使进程启动失败返回的 `"error"` / `"timeout"` 同样被拒）。安装器保持 NSIS 默认的 CRC 校验，损坏的安装包进不了安装段；Windows 目标的压缩级别设为 `normal`（其余目标保持 `maximum`）以兼顾打包与解压速度。预加载模块以 `file:` URL 交给 `--import`：Windows 上的盘符路径会被当成 URL 协议。代价是不再有“先解到别处再复制”的保护：安装中断会在安装目录留下半成品，重跑安装器即可；上游的桌面安装器用暂存目录加整目录改名同时保住两者，本仓暂未引入那套机制。改写的安装段同时以 `kernel32::GetTickCount` 在安装器内部计时：总安装时间、进程检测（含是否弹提示与等待耗时）、旧卸载器执行、旧归档搬运与恢复、目录搬移、残留清扫、归档写出、`heluo-7za` 每次尝试与解压累计耗时、写卸载器、尝试次数和退出码（受控字符且限长）、文件安装阶段与文件安装后的收尾阶段；成功路径在段尾（注册表与快捷方式之后、`!macro doStartApp` 之前）写回执并随后调度旧树清理，解压取消与关键文件缺失路径在退出前写，均经临时文件改名写入 `$INSTDIR\resources\install-timing.json`；回执写失败被清除错误标志，不改变安装结果。应用读取回执后立即删除，下次启动不再重复记录。钉住的模板必须仍然带着这次改写所依赖的各行，每行恰好一次，否则构建失败而不是悄悄退回默认流程；预加载模块改写后写一份回执，构建脚本读不到回执就不报告安装包。Windows 包归档的 7-Zip 过滤器固定为 BCJ，即安装器自带解码器认得的那一个（自动选择可能挑到它解不了的，例如依赖携带的 ARM64 可执行文件）。其他目标的构建不受影响。

### 11.1 应用内升级交互

更新源来自校验通过的员工包配置。壳按平台和通道获取清单，校验安装包 SHA-512，并在配置公钥时校验清单的 Ed25519 签名。默认使用 HTTPS，显式登记的内网源可使用 HTTP。可信清单匹配时可以复用已下载文件；交接前重新校验。包缺失或变化时提供下载重试，先重新核对版本。

**块级差分**：Windows NSIS 更新带 `.blockmap` 时先做差分：与上一版相同的块从本机保留的上一版安装包复制，其余按区间向更新源取。两个待取区间之间不大于 16 KiB 的可复用段并入同一次请求，单次请求不超过 4 MiB；同时至多 4 个请求，单个区间失败后分别等待 500 毫秒与 1500 毫秒各重试一次，网络错误与 408、429、5xx 重试，其余 HTTP 错误不重试。需要取的字节超过整包的 85%、没有可复用的块、差分所需的上一版安装包或块映射缺失，或差分结果未通过 SHA-512 时，改取完整包。其他平台与安装形态直接取完整包。

**断点续传**：完整包写到安装包旁的 `<安装包名>.part`，旁边的 `<安装包名>.part.json` 记下版本、SHA-512、更新源给出的 `ETag`、是否声明 `Accept-Ranges: bytes` 与总体积。再次下载同一版本时从 `.part` 已有的长度续传：请求带 `Range` 与 `If-Range`，更新源答 `206` 且 `Content-Range` 的起点与已有长度一致才追加；答 `200`、`416` 或起点不符时丢掉 `.part` 从头取；更新源既未给出 `ETag` 也未声明支持字节范围时不请求续传。`.part` 属于别的版本或 SHA-512、不是普通文件或比清单的体积更长时同样丢弃。下载完成后核对长度与整包的 SHA-512，通过才改名顶替安装包；续传来的字节核对不符时丢掉 `.part` 再从头取一次。磁盘剩余空间小于安装包时不开始下载，写入中途空间用尽时清除 `.part`；清理更新缓存时一并清除其他包遗留的 `.part` 与 `.part.json`。

**进度与取消**：更新器至多每 200 毫秒报告一次进度（百分比、已收到的字节、总体积、按最近 5 秒收到的字节计的速率、是否差分），首尾各报一次。浮层与状态页在原位更新进度条和一行文字，不为进度重新加载页面；主进程只把数字经 `window.__heluoSetProgress` 交给页面，页面未加载完时等加载完成再告知。总长度未知时进度条为不确定态，只显示已收到的体积。Windows 任务栏同步显示进度，总长度未知时为滚动条；macOS 的 Dock 只显示百分比（它一旦进入不确定态就不再回到百分比），Linux 没有不确定态，总长度未知时不显示。普通更新在展开的浮层里提供「取消下载」，收起的条上显示百分比；取消后更新回到可再次下载的状态，已取到的 `.part` 留给下一次，差分已取到的部分不保留。退出应用同样结束进行中的下载。强制更新在状态页显示进度，不提供取消。

**更新摘要**：清单可带可选字段 `releaseNotes`（字符串或字符串列表，`latest*.yml` 与 `latest-linux.json` 通用）。壳把它整理为纯文本：去掉控制字符，整理空白后至多 6 行、合计 500 个字符，任一行形如标记（例如 `<b>`）时整份不采用。摘要只在浮层展开且更新尚未安装（可下载、已下载）时逐行列出，以纯文本渲染。`releaseNotes` 不参与清单签名；发布脚本当前不产出该字段，清单没有它时浮层不显示摘要。

普通更新在工作台页面成功加载且主窗口进入前台后，展开右上角的「小原 Work vX.Y.Z 已下载」，保留工作台焦点。可从右上角提示、托盘的「版本与更新」或窗口内快捷键打开浮层：macOS 使用 `⌥⌘U`，Windows 与 Linux 使用 `Ctrl+Alt+U`；浮层可用之前，后两个入口都不动作。「稍后提醒」将该来源、通道及目标版本的提示延后 24 小时，跨重启有效。目标版本变化、延后到期后回到前台时按就绪状态提示。浮层使用随包的 `brand/update.html`，主进程只处理本地页面主框架当前渲染版本的固定操作。

| 安装形态 | 交接 |
|---|---|
| Windows 员工包（NSIS） | 停机后先由壳调用内置安装器自动保留受管回滚归档（历史非 v1 profile 无归档时记警告放行）；NSIS 确认唯一安装范围时退出并拉起安装器（`install-nsis`），无法确认范围时定位安装包（`reveal-nsis`）。进程存活不是工作台就绪的证据。 |
| macOS DMG、银河麒麟 deb | 通过系统文件关联打开安装包。打开后工作台继续运行，员工可重新打开安装包，或在准备好时选择「退出小原 Work」。打开失败可重试或定位文件。 |

回退到尚未管理随包小原AI助手的桌面版本时，先在当前客户端的 DSH「插件」页关闭小原AI助手，再退出客户端并回退。旧版安装器会拒绝选中与目标底座不匹配的扩展，错误码为 `EXTENSION_VERSION_MISMATCH`。

主进程在用户数据目录 `updates/notice.json` 保存待确认目标、延后时间和已确认版本。安装交接后按已知进程状态显示「等待安装完成」或「更新安装未完成」。上次安装结果未知时保留等待状态，分别标明待确认版本和可定位的已校验包版本。已确认的安装失败仅影响同一目标的操作。运行版本与记录目标匹配、工作台就绪且提示实际展示后，记录一次「已更新」。普通安装交接失败后，在确认工作台已停止时恢复工作台。停止超时会结束本次安装请求，迟到的退出回执只触发工作台恢复。

强制策略由可信清单和用户数据目录 `updates/policy.json` 的原子持久化策略共同决定：只要当前版本仍不满足已生效的 `minSupportedVersion` 或强制目标版本（包括更新源暂不可达、更新配置或资产读取失败，或更新源回退版本但仍低于 `minSupportedVersion` 的情形），工作台即保持 `UPDATE_REQUIRED` 拦截，仅在版本已满足要求或收到可信解除清单时放行并清理持久化策略；若离线前本地更新缓存已存在并通过 SHA-512 校验对应目标包，可直接进入安装或打开交接，否则停在重试状态页。强制更新页仅接受当前渲染对应的操作，下载期间没有可接受的操作。正在使用工作台时从下载重试获知强制策略，当前操作可继续，更新提示取消延后入口，下次启动时应用强制门禁。

正式制品需核对 Windows x64 NSIS 安装包的下载、定位、管理员维护、旧归档保存与回退，macOS arm64 DMG 和银河麒麟 deb 的系统交接，以及重开版本、数据保留和强制更新断网恢复。目标内网更新源上另需核对差分取块的请求数与耗时、断点续传（更新源对安装包返回 `Accept-Ranges: bytes` 与 `ETag`）、下载中的进度与取消，以及 Windows 任务栏进度。企业源和目标终端安装结果以实机记录为准。企业源和目标终端安装结果以实机记录为准。
## 12. 未决事项

| 问题 | 需要谁回答 | 影响 |
|---|---|---|
| Electron 44.7.0 内嵌 Node 下 `node:sqlite` 与凭据存储在 Windows / Linux 的实机表现（macOS 本机已证实可写） | 平台组（计划 P0 #10） | 跨平台方案是否成立 |
| 企业 npm 源 / 索引 preset 的内容与写入位置 | 平台组（计划 P0 #6） | 首启是否增加 preset 与 profile 级补丁层写入 |
| 独占 profile `heluo-desktop` 与固定端口的真机表现（含自定义 profile 经内嵌运行时从 web 模板创建、窗口的本地状态跨启动保留） | 平台组 | 现有冒烟证据均取得于共用 `web` profile 时 |
| 遗留子进程识别与回收在三平台的实机表现：强杀主进程后遗留的 dsh 子进程被下次启动自动回收、第三方程序占用端口时绝不回收并明确提示 | 平台组 | 回收与租约机制只有离线用例；真机表现待回写验证记录 |
| 企业会话可被不带企业插件的 profile（员工自行运行的上游 `dsh web`，或本机 Web 版退役前留下的 `web`）列出并续写（§6） | 项目负责人 | 已接受；合规另有要求时壳改用独立的 `DSH_HOME`，不再与同一 `$DSH_HOME` 下的终端 dsh 共用会话 |
| 内置运行时在 Windows 与 Linux 上的构建与运行 | 平台组（计划 G3、G4） | 两平台的安装包是否携带可用的载荷；目前只有 mac-arm64 在本机构建并运行过 |
| 包操作改用载荷 Node 与 pnpm 后的跨平台实机表现：Windows 的 `node.exe` 启动、`pnpm store path` 的输出形态、store 预检在两平台的落点 | 平台组（计划 P0 #8、P2） | 统一 pnpm 一轮只有 mac-arm64 冒烟与离线用例；真机首启复测后收口 |
| 托盘在麒麟桌面环境下的可用性 | 平台组（计划 P4） | 关窗行为 |
| 归档布局在 Windows 与 Linux 上的构建、安装与运行（NSIS 写入单个归档的安装耗时、Defender 对归档与解包树的实时扫描） | 平台组（计划 G2） | 安装提速的实测收益目前只有 macOS `--dir` 的文件数对比；Windows 真机数字待 G2 取证 |
| 闭包收敛后的归档在 Windows 与 Linux 上的构建、安装与运行（依赖合并后的 dsh 启动、只带一个 Office 引擎并去掉 `sources/` 与界面数据时的文档转换） | 平台组（计划 G2、G4） | 目前只有 mac-arm64 本机构建与探针；Windows x64 闭包只有离线对账的文件数与体积 |
| Windows 安装器直接解到安装目录后的真机表现：构建、静默安装、企业应用控制策略下从 `$PLUGINSDIR` 启动 `heluo-7za.exe` 子进程准入（获准时安装成功、被拦截时以错误码 `2` 明确失败）、跳过自复制后 `$LOCALAPPDATA` 无冗余副本、安装中断留下的半成品、解压失败时的自动重试与 `MB_RETRYCANCEL` 弹窗及错误详情、关键文件缺失提示、安装耗时回执与首启日志 `install.timing` 的实际生成，以及安装耗时的降幅 | 平台组（计划 G2） | 本次新增的自动重试、弹窗、安装计时宏（含细分与段尾计时）、旧版目录级搬运与分离删除、进程内进程检测及升级无提示自动关闭与有界轮询，以及延后执行的 `install.environment` 磁盘与杀软探测只有离线断言，尚未在 Windows 上编译、安装或验证其交互及预计收益；其余仍只有基于 NSIS 模板与 `7zip-bin` 路径解析的离线测试与预加载冒烟 |
| 随包 Pulsar SDK 单文件裁剪后的 Windows 安装耗时（回执中 `extractMs` 与安装文件数前后对照）及办公网真实 Pulsar 收发验收 | 平台组（计划 G2、办公网验收窗口） | 离线用例与 macOS arm64 本机锁定原生库加载已通过；Windows 真机安装回执和办公网 Token/TLS 下的 producer/consumer、ack/negativeAck、`getPartitionsForTopic` 仍待目标环境实测 |
| Windows 载荷裁掉非运行目录与 12 个 `DLLs/` 文件、并把标准库打成归档后的真实暂存、安装与运行（CI 的 Windows 冒烟：`sys.path` 里的归档位置、虚拟环境、东八区与 UTC 下的导入；Office 文档转换） | 平台组（计划 G3） | 目前只有锁定归档过裁剪函数的文件数、macOS 上的运行期代理，以及宿主 Python 对替身标准库的真实打包；没有在 Windows 上暂存或运行过 |
| 载荷在 Windows 上原地使用的真机表现：首次调用返回的路径、Harness home 下不再有副本、agent 正运行安装目录里的脚本时升级应用 | 平台组（计划 G2） | 只有补丁层表达式的离线用例；macOS 与 Linux 仍复制到 Harness home，此前的探针结论不变 |
| 包内不附带许可与声明文件之后的第三方再分发许可书面结论 | 项目负责人 | 负责人已裁决不随包；再分发许可对保留许可与版权声明的要求因此未满足，§1 所列的可分发前提仍然开放 |
| 启动链路并行化之后，首启与日常启动在目标终端的实际耗时（成品包、三平台、企业内网更新源与 IAM） | 平台组（内网取证） | 目前只有离线用例，没有改动前后的真机对照；`startup.timing` 与首启日志的分步耗时已具备，判据是同一台机器、同一份包在改动前后的两份日志 |
| 原生右键菜单、工作台缩放、三平台开机自启与全局热键的目标机行为（macOS/Windows 登录项与 `--hidden` 参数传递、Windows `titleBarOverlay` 在非 100% 缩放下的表现、银河麒麟/UOS XDG 自启与托盘勾选、Electron 44.11.5 下 `globalShortcut` 冲突表现） | 平台组 | 目前只有离线单测与装配用例，成品包与三平台真机验收待补 |
| 登录 shell 环境缓存与按需加载在目标终端的表现：装有 nvm、conda、oh-my-zsh 的机器上命中缓存时 `envMs` 的前后对照；启动文件之外的变化（被 source 的文件、`/etc/paths.d`、VPN 切换后的动态代理变量）滞后一次启动是否可接受；托盘修复重新询问的等待；Windows 冷盘与 Defender 扫描下开窗前解析量变化的幅度；麒麟等 Linux 桌面上 zsh/bash 启动文件清单是否贴合实际 | 平台组（内网取证） | 目前只有离线用例与本机探针（§10），没有真机对照。判据是同一台机器连续两次启动的 `startup.timing`（`envMs`、`envSource`、`windowReadyMs`）。滞后一次启动是留存方案的固有代价，体感不可接受时需另行裁决是否改为命中后重启工作台 |
| 目标内网更新源是否对安装包返回 `Accept-Ranges: bytes` 与 `ETag`（断点续传以此为前提），以及差分取块、进度与取消在目标网络与终端上的实际表现 | 平台组（内网取证） | 更新源不支持时不请求续传，每次从头取完整包；目前只有离线用例。示例 nginx 配置的静态文件默认返回这两项响应头，未在目标 nginx 上验证 |
| 壳内登录会话保留与受信打开在目标机的表现：壳内登录后发起插件授权不出现账号密码输入并回到插件回调，自动关窗、取消后与登录 8 小时后再发起仍不重输，冷启动与壳内登出后必须重输，切换账号后不得以上一个账号的身份进入；服务端票据到期后重输（需在缩短有效期的测试环境验证）；真实 IPC 句柄上的往返与 `sse` 推送流在真实宿主上的释放 | 平台组（内网取证）、安全评审 | 目前只有离线用例与替身句柄的往返；是否接受「进程内保留会话」的安全代价由项目负责人裁决，裁决前开关保持缺省关闭 |
| 云文档接入方何时支持 `token_exchange` | 云文档厂商 | 支持后把端点登记进 `tokenExchangeTargets`，插件改经 `exchangeAudienceCredential` 取不透明句柄，受信打开对该插件退场 |
| 发布脚本是否在更新清单里写入 `releaseNotes`；该字段不参与签名，被篡改的摘要只会被显示 | 项目负责人 | 不写入时浮层不显示摘要；摘要只用于显示，不作为安装依据 |
| electron-builder 26 把每个解包文件列入一条通配串（minimatch 3 的 64 KiB 上限）；26.17 起改为逐文件标记，届时 `unpackedTrees` 的整目录文件集可退场 | 平台组 | 升级 electron-builder 钉版时同步简化 |
| 无边框窗口在 Windows 上的实机表现：叠在右上角的最小化、最大化、关闭按钮与工作台顶栏是否重叠（顶栏留空取按钮的实际起点，并以 144 像素为下限）、拖动、贴靠、最大化边距、Alt+Space 系统菜单、Win10 与 Win11 样式差异，以及顶边双击的最大化与还原（按 Electron 44.7.0 与 Chromium 152 的源码，拖拽区按标题栏命中交给系统处理；壳未在 Windows 上另加拖拽带）。2026-12-04 只有合成页面上的离线用例与 macOS 实机探针，真实工作台页面在 Windows 上未验 | 项目负责人（Win10 x64 VM，计划 G2） | 留空的下限与顶栏的选择器是否需要调整；按钮的配色与高度 |
| 渲染进程异常自愈在 Electron 44.7 实机上的表现：真实 `crashed` / `oom` / `killed` 后的页面重载与 `trustedOrigin` 重连、无响应 15 秒宽限与原生对话框、`status.html` 在严格 CSP 下经 `loadFile` 加载本地吉祥物图片 | 平台组（目标机取证） | 目前只有纯状态机单测与 Electron 替身装配用例；真实崩溃、OOM、卡死与 CSP 下的图片加载未复现。图片已在 CSP 中显式放行 `file:`，不依赖 `'self'` 对 file 源的匹配行为，但真实渲染仍待目标机确认 |
| 主窗口几何记忆在 Electron 44.7.0 实机上的行为：`unmaximize` 事件触发时 `getBounds()` 是否已是恢复后的正常几何、最大化状态下拔掉所在显示器、外接屏热拔插与 125%/150% DPI 切换，以及 Windows 上 `renameSync` 覆盖已存在文件的语义 | 平台组（目标机取证） | 目前只有纯模块与 Electron 替身用例；真机表现待回写验证记录 |
| 统一菜单命令模型、显式设置契约（`window.__heluoDesktopCommand` v1）与跨平台入口在三平台的实机表现：macOS 菜单栏中文项与系统快捷键/「设置…」联调、Windows/Linux 托盘「设置…」「关于 小原 Work」及无托盘「帮助」菜单兜底 | 平台组（目标机取证） | 目前仅有纯模块与 Electron 替身离线用例；macOS 实机冒烟与 Windows/Linux 真机验收待目标机执行并回写 |
| Windows Office 引擎单包按需解压在目标机与 VDI 上的实机表现：安装/升级耗时降幅、首次触发 Office 转换时的按需解压耗时与杀软扫描表现、版本未变跨升级复用 `%LOCALAPPDATA%\heluo-forge\office-engine\`、以及真实卸载后的缓存清理 | 平台组（目标机 / VDI 取证） | 目前只有打包、解压、钩子与 `afterPack` 离线用例及本机压缩/解压基准；Windows 真机与 VDI 端到端实测待取证 |

计划 §4.3 把首启第三步写为「向 `heluo-desktop` profile 写入 `cordis.patch.yml`」。现行私版制品把企业配置放在 tgz 内的 `dsh.bundle.patch`，由宿主随包装载，安装器不写 profile 级补丁层。壳当前不写 profile 级补丁层：同一行出现在两层时归属不明。是否还需要它（企业 npm 源 / 索引 preset 等 profile 级组合），由计划 P0 第 6 项的结论决定；项目负责人 2026-11-24 确认在此之前留空。
