# 小原 Work 桌面壳

状态：可用（本地逻辑与装配层离线单测完备；渲染进程崩溃自愈、无响应提示、状态页 CSP、本地化右键菜单、工作台缩放、开机自启与全局唤起热键已接入离线用例；已接入 `release-bundle` 统一构建生成四端草稿制品，macOS arm64 完成部分真机冒烟与窗口/日志探针；Windows/Linux 实机安装、真实企业 IAM 与产物签名待验收，真实崩溃/OOM 与 CSP 下的图片加载待目标机取证，见[未验证项](#未验证项)）。

> `@heluo/forge-desktop` 是河洛（Heluo Forge）自有的 Electron 桌面宿主工程：以单窗口加载本机独占的 `dsh --profile heluo-desktop`（回环端口 `30810`），配合系统托盘驻留、首启企业资产初始化、内置运行时托管、无边框窗口适配与按天事件日志，不修改 DSH 源码，也不编译上游 `apps/desktop`。

- **详细设计**：[桌面壳详细设计](../../docs/design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）
- **实施与打包计划**：[桌面端成套打包工作计划](../../docs/plans/2026-11-19-desktop-bundle-packaging.md)（CORP-DSH-PLAN-026）
- **内置运行时验证记录**：[desktop-primary-runtime.md](../../docs/design/verification/desktop-primary-runtime.md)

## 核心清单与打包载荷

### 依赖与锁文件

| 文件 | 作用与约束 |
|---|---|
| `package.json` | `devDependencies` 精确钉死 `electron@44.11.5` 与 `electron-builder@26.0.12`（`package-shape.test.mjs` 拒绝浮动版本；该版内置 Node 24.22.3 满足仓库 `>=24.22.3` 下限，并位于 dsh 原生加载器 `node-addon-require-builtin@0.1.10` 的 Electron 指纹白名单内；白名单外版本在宿主启动准备阶段失败）；`engines.dsh` 与锁定运行时一致，仓库离线单测无需安装 `electron` |
| `runtime-lock.json` | 锁定 `@deepseek-ai/dsh` 与 `pnpm`（与根 `packageManager` 同版）制品的字节数与 SHA-256；`pnpm` 由内置运行时暂存器统一解包，应用内仅保留一份 |
| `primary-runtime-lock.json` | 逐字节钉住上游同版本内置运行时载荷（Node.js 与根 `.node-version` 同版、CPython 及 Office Python wheel） |
| `resources/status.html` / `resources/update.html` / `resources/display-picker.html` | 壳自带零 preload、零外链的本地品牌引导/失败诊断页、更新提示浮层页与屏幕选择器页 |
| `enterprise-config.mjs` | 企业配置的声明，全仓库只此一份：登记每个发布配置键的归属、类别、落点与说明，只写键不写取值。出包工具链与检查器读取它，工作流的映射块由它生成；它不在 `files` 里，不随包分发，壳的运行时也不导入它。见[企业配置声明与读取机制](../../docs/architecture/enterprise-config.md) |

> Electron 二进制与 builder 依赖可通过环境变量 `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 指定镜像源（仅环境配置，不入库）。

### 载荷暂存、裁剪与归档策略

- **最小运行时闭包（`scripts/lib/desktop-payload.mjs` + `scripts/stage-desktop-payload.mjs`）**：
  - 排除 TypeScript 源码/声明、source map、调试符号，以及第三方包的 `test`/`docs`/`examples`/`CHANGELOG*` 与非许可类 `.md`（`@deepseek-ai/*` 文档照常保留）；打包时运行时闭包收进 `app.asar`，原生库与可执行体解包在 `app.asar.unpacked` 并由 `afterPack` 逐文件核对。
  - 按目标平台裁剪第三方 `prebuilds/`、仅留目标 Office 引擎并移除原生引擎 `sources/`（Windows 另移除 `program/share` 下 9 个纯 GUI 目录，在 `resources/THIRD-PARTY-SOURCES.txt` 标明源码来源）；随后做嵌套依赖去重与预算门禁校验。
- **内置运行时载荷（`scripts/stage-primary-runtime.mjs`）**：
  - Windows 目标移除 `DLLs/` 中 12 个无用文件（测试扩展及 `tkinter`/Tcl/Tk），且 CI 任务启用 `--stdlib-archive` 将纯 Python 标准库与源码哈希校验字节码打成确定性归档。
- **许可文件处理（`scripts/lib/licence-documents.mjs` + `scripts/lib/desktop-after-pack.mjs`）**：
  - 按项目负责人裁决，暂存阶段与 `afterPack` 按文件名清理 dsh 闭包、内置运行时与 Electron 自身的许可/声明文档（同步更新 wheel `RECORD`），代码文件不动；品牌与员工包按清单原样交付。
- **各平台打包形态（`scripts/build-desktop-installer.mjs`）**：
  - **Windows NSIS**：`compression: 'normal'`、`deleteAppDataOnUninstall: false`，经 `scripts/lib/desktop-nsis-direct-extract.mjs` 直解至 `$INSTDIR`（不向 `$LOCALAPPDATA` 自复制安装器），7-Zip 过滤器固定 BCJ。
  - **macOS DMG**：`--target mac` 输出压缩 DMG，`afterPack` 仅保留中英文 `.lproj`（`Base`/`en`/`zh_CN`/`zh_TW`）。
  - **Linux（`--arch x64|arm64`）**：输出 `.deb` 并沿用 `electronLanguages` 语言集。

## 模块结构（`src/` 核心模块）

模块间不互持状态，仅通过参数与回调传递；`shell.mjs` 接收注入的 Electron 接口以支持离线测试，仅 `main.mjs` 依赖真实 `electron`。壳内的状态集中在 `shell/context.mjs`，按唯一写入者分组：`shell/` 下的每个控制器只写自己的一组，要改另一组时经装配层给出的 `bridge` 请所有者动手，控制器之间不互相 import。

| 分类 | 文件 | 职责 |
|---|---|---|
| 入口与装配 | `src/main.mjs` | 程序入口：连接真实 `electron` 与安装后路径 |
| | `src/shell.mjs` | 装配根：单实例锁、应用事件接线与启动编排；把共享依赖交给 `shell/` 下的控制器并让它们彼此可达，不持有或写入状态 |
| | `src/shell/context.mjs` | 壳的状态容器：按唯一写入者分组，只承载初始值 |
| | `src/shell/lifecycle-controller.mjs` | 退出与致命失败：`quit`、`report` 与更新交接后的退出 |
| | `src/shell/first-run-controller.mjs` | 首启、命令行工具的登记与修复，以及各项重试 |
| | `src/shell/workspace-controller.mjs` | 工作台的启动、停止、profile 核对与首个页面加载 |
| | `src/shell/window-controller.mjs` | 主窗口与内容视图、状态页、导航与权限处理器、屏幕采集请求处理器的注册与随窗口注销 |
| | `src/desktop-commands.mjs` | 桌面端统一命令模型（纯模块）：声明跨平台命令、启用谓词、版本号格式化、修订键与显式工作台设置契约脚本（`window.__heluoDesktopCommand` v1） |
| | `src/shell/application-menu.mjs` | macOS 原生中文应用菜单适配层：消费命令模型、保留原生 `role` 并按修订键缓存重建 |
| | `src/shell/tray-controller.mjs` | 统一菜单与托盘控制器：单一刷新入口（`syncMenus` / `refreshTray`）与统一命令分发器（`dispatchCommand`），同步托盘、macOS 应用菜单与 Windows/Linux 无托盘「帮助」菜单 |
| | `src/shell/native-ux-controller.mjs` | 桌面原生交互装配：工作台右键菜单、缩放与偏好、开机自启、全局唤起热键 |
| | `src/shell/update-controller.mjs` | 更新检查、下载（进度转达、取消）、提示与安装交接的状态机 |
| | `src/shell/environment.mjs` | 登录 shell 环境的一次性解析与 profile 目录定位 |
| | `src/shell/startup-timing.mjs` | 启动的分步耗时，`startup.timing` 只报一次 |
| | `src/shell/messages.mjs` | 产品名与失败指引文案 |
| | `src/errors.mjs` | 统一错误类型 `ShellError` 与无秘密错误码构造 |
| | `src/layout.mjs` | 壳与暂存/打包工具共享的打包资源相对路径契约 |
| | `src/physical-paths.mjs` | 将 `app.asar` 内路径映射为 `app.asar.unpacked` 物理路径（供 `spawn`/外部进程访问） |
| | `src/foundation-web.patch.yml` | 已核验 Forge profile 的启动期覆盖层，确保 `webserver`/`web-runtime` 等待 `forgeEnterpriseBase` |
| 运行时与子进程 | `src/runtime.mjs` | `dsh` 子进程生命周期状态机（`idle → starting → ready → stopping → stopped`/`failed`），识别 `UPGRADE_STATE_FAILED` 门禁错误前缀并呈现为稳定错误码，进程结束后收尾管道尾部输出（至多 1 秒） |
| | `src/embedded-cli.mjs` | `dsh` 唯一入口：在 `loadStart` 计时与导入 DSH 之前调用升级状态门禁，随后以 Node 运行并将载荷 Node + `bin/pnpm.mjs` 通过 `runCli({ packageManager })` 交予 `dsh` |
| | `src/dsh-upgrade-state.mjs` | DSH 0.4 升级状态门禁、`<DSH_HOME>/storages/{workspace,schedule}.json` 自动快照、清单摘要核验与离线恢复纯模块（`0700`/`0600` 原子写入，最多保留最近 3 份完整快照且保护当前指针快照） |
| | `src/primary-runtime.mjs` | 校验随包内置运行时并输出子进程环境变量 `DSH_PRIMARY_RUNTIME` |
| | `src/pnpm-store.mjs` | 在 profile 目录探测载荷 pnpm 的 store 路径供首启预检，探测失败静默回落 |
| | `src/process.mjs` | 一次性子命令执行与超时封装；向安装器提供 `dsh` 入口与插件脚本（`embeddedScriptExec`）执行器 |
| | `src/shell-env.mjs` | 登录 shell 环境合并与子进程环境净化（剥离 Node/Electron 开关及外部 `DSH_PRIMARY_RUNTIME`）；登录 shell 相对图形进程环境的差量及其加密留存，命中时启动不再等待登录 shell |
| 首启、认证与诊断 | `src/first-run.mjs` | 企业资产发现与完整性校验、首启标记与委托安装器（`init-enterprise-plugin.mjs`）初始化 profile |
| | `src/diagnostic.mjs` | 失败诊断汇总：安装器结论提取（含 `IAM_DISCOVERY_FAILED` 原因里的诊断目标）、退出码/信号与标准流尾部截断脱敏、`status.html` 参数拼装 |
| | `src/iam-probe.mjs` | 对安装器报告的 IAM Discovery 地址依次执行 DNS、端口与 HTTP 连通性诊断；首次运行诊断时加载 |
| | `src/iam-login.mjs` | 企业账号独立认证窗口与视图的导航边界（响应视口与重定向边界）；每次尝试用独立分区，员工包开启会话保留时改用进程内保留的会话；工作区首次请求登录时加载 |
| | `src/auth-frame.mjs` | 认证窗口与受信窗口共用的单栏无边框标题栏、工具栏（平台名、站点域名、加载进度条、刷新、内联失败重试）与沙箱视图布局；随 `iam-login.mjs` 或 `trusted-open.mjs` 加载 |
| | `src/iam-window-size.mjs` | 认证窗口与受信窗口上次用户尺寸的持久化与工作区边距约束；随 `iam-login.mjs` 或 `trusted-open.mjs` 加载 |
| | `src/iam-session.mjs` | 展示身份页面的 Electron 会话：登录尝试的独立分区，或员工包开启会话保留时进程内固定复用的内存分区；会话级处理器只注册一次并按 web contents 分派到各窗口的守卫，按宿主状态流的报告释放 |
| | `src/iam-events.mjs` | 宿主员工会话状态推送流（`GET /api/forge-iam/events`）的解析、断开后重开与停止，以及「一次状态变化是否结束保留的会话」的判定 |
| | `src/trusted-open-codes.mjs` | 受信打开拒绝码在壳侧的声明；与底座侧的声明由仓库契约用例核对一致 |
| | `src/trusted-open.mjs` | 插件授权页的受信打开：开窗前依次判定开关、请求、插件登记、地址、origin 与会话；独立窗口的导航约束、命中回调自动关窗与审计事件；宿主首次经通道请求时加载 |
| | `src/iam-channel.mjs` | 运行时子进程 IPC 句柄上受信打开通道（`heluo-desktop-iam/1`）在壳侧的一端：核对请求形状、转交开窗、以固定码答复 |
| 桌面原生交互 | `src/native-ux.mjs` | 纯规则：本地化右键菜单模板、缩放步进与按键识别、登录项设置、Linux XDG 自启条目、默认全局热键常量 |
| | `src/preferences.mjs` | `userData/preferences.json`（schema 1，0600 原子写入）的读取、校验与保存 |
| 窗口、导航与更新 | `src/launch-url.mjs` | 解析 `dsh web: <url>` 行、识别端口冲突；`repeatable` 剥离查询串、片段与 `token=` 值 |
| | `src/loopback.mjs` | 唯一回环地址判定（仅允许 `http://127.0.0.1:<port>`） |
| | `src/navigation.mjs` | 全局导航与新窗口处置（无凭据 `http(s)` 与严格白名单 `mailto:` 分别交系统浏览器或系统邮件客户端，其余拦截）、壳自带页面地址校验与权限请求判定（剪贴板写入；屏幕采集只判是不是屏幕与是否可信主框架） |
| | `src/display-capture.mjs` | 屏幕采集请求的判定与答复：帧、来源、用户手势、画面与单飞；macOS 15 及以上交给系统选择器，其余平台调用壳的选择器并交付用户选定的一个来源（只含视频） |
| | `src/display-picker.mjs` + `resources/display-picker.html` | 壳自绘的屏幕选择器（首次需要时加载）：模态加固窗口，来源以文本下发，页面只以自身文件的页内片段应答 |
| | `src/lifecycle.mjs` | 关窗隐藏、托盘恢复与退出时序判定 |
| | `src/renderer-health.mjs` | 渲染进程结束的滑动窗口、自动重载退避与无响应宽限状态机；时钟与定时器注入，不依赖 Electron |
| | `src/window-chrome.mjs` | 平台无边框判定、原生控制按钮布局配色，以及向内容页注入顶部拖拽与按钮避让样式 |
| | `src/window-state.mjs` | 主窗口上次正常态几何的持久化与启动/归位计算：多显示器可见性、按最大交集选屏、原子读写与受控错误码 |
| | `src/updater.mjs` | 内网静态更新源检查、SemVer 比较、下载（块级差分、断点续传、进度与取消）与哈希校验、更新摘要解析；启动读取员工包的更新设置时加载 |
| | `src/update-notice-state.mjs` | 更新提示浮层的延迟/版本状态持久化；随 `updater.mjs` 加载 |
| | `src/update-notice-view.mjs` | 更新提示浮层视图（`resources/update.html`）动作分发、隔离加载与下载进度原位告知 |
| 日志 | `src/log.mjs` | 按天事件日志（`logs/shell-YYYY-MM-DD.log`，0600，保留 7 天）、脱敏规则与未捕获异常处理 |

## 历史安装的覆盖升级

早期桌面 `heluo-desktop` profile（包括 `v0.1.34`）可能把插件的 `file:` 依赖指向旧 App 内的员工包。管理员须先完全退出旧 App 及其 Host，使用该 profile 实际的 `DSH_HOME`，在旧 App 仍在原位时运行新版员工安装器的准备命令：

- **源码工作区（仓库根目录）**：
  ```sh
  node scripts/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```
- **已挂载新版 macOS DMG**（将 `FORGE_CANDIDATE_APP` 设为挂载卷中新版 App 绝对路径）：
  ```sh
  ELECTRON_RUN_AS_NODE=1 "$FORGE_CANDIDATE_APP/Contents/MacOS/heluo-forge-enterprise" \
    "$FORGE_CANDIDATE_APP/Contents/Resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
    --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```
- **Windows**（将同次构建新版 NSIS 安装包解包或安装至独立目录并赋给 `$ForgeCandidate`，在原 profile 所属用户的 PowerShell 中执行）：
  ```powershell
  $PreviousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE
  try {
      $env:ELECTRON_RUN_AS_NODE = '1'
      $ForgeCandidateInstaller = Join-Path $ForgeCandidate 'resources\enterprise-assets\installer\init-enterprise-plugin.mjs'
      & (Join-Path $ForgeCandidate 'heluo-forge-enterprise.exe') $ForgeCandidateInstaller --prepare-desktop-rollback --profile heluo-desktop --maintenance --json | Out-Host
      if ($LASTEXITCODE -ne 0) { throw '旧交付归档准备失败，停止覆盖安装。' }
  } finally {
      $env:ELECTRON_RUN_AS_NODE = $PreviousElectronRunAsNode
  }
  ```
- **Linux**（将新版 `.deb` 用 `dpkg-deb -x` 解至独立目录并将应用二进制绝对路径赋给 `FORGE_CANDIDATE_BIN`，以原 profile 所属用户执行）：
  ```sh
  ELECTRON_RUN_AS_NODE=1 "$FORGE_CANDIDATE_BIN" \
    "$(dirname "$FORGE_CANDIDATE_BIN")/resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
    --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```

以 `desktop-rollback-prepared` 为通过判据（受管底座、研发套件、随包扩展、小原与伴随包的 `file:` 归档保存在 `$DSH_HOME/enterprise-archives/desktop-rollback/`），通过后再覆盖安装并启动新版。回滚从本地归档恢复旧扩展，不再依赖旧 App 安装目录仍存在。若升级替换失败，可通过宿主恢复旧包并核对归档、配置与回执（Windows 旧 profile 另核对 `.heluo-archives`）；旧套件恢复失败时保留首个真实错误，不再执行成员钉定。遇 `ROLLBACK_UNAVAILABLE` 按[安装与回退要求](../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)保留现场并恢复受信旧交付。

## 运行边界

- **独占 profile 与固定回环端口**：仅监听 `127.0.0.1:30810` 并独占 `heluo-desktop` profile（端口不与上游 `dsh web` 的默认 `3080` 相同，不共用官方 `desktop` profile），窗口 origin 跨启动不变以保留 `localStorage` 草稿与布局；会话位于 `$DSH_HOME` 顶层，同一 `$DSH_HOME` 下的其他 profile 可读到，企业凭据库按 OS 用户目录独立存放。
- **窗口先行与安全隔离**：首启或初始化失败时先展示本地 `resources/status.html`（无 preload、无外链），托盘支持「重试企业配置」幂等续跑，不在企业补丁装配前暴露未打补丁的默认界面。所有内容视图、认证视图与屏幕选择器均启用 `contextIsolation` + `sandbox`、禁用 `nodeIntegration` 与 preload。权限检查一律拒绝；权限请求只放行可信主框架的剪贴板写入，以及已完成加载的同源工作台主框架的屏幕采集——后者还须经采集请求处理器判定（帧、来源、用户手势、单飞）并由用户在壳的选择器（macOS 15 及以上为系统选择器）中选定，只交付视频，摄像头、麦克风与读取剪贴板仍拒绝。口径见[壳内认证与数据](../../docs/design/services/desktop-shell/02-iam-security-and-data.md)。
- **渲染进程异常自愈**：工作台渲染进程结束（`crashed`/`oom`/`killed` 等，`clean-exit` 除外）时在 60 秒滑动窗口内至多自动重载 2 次（退避 1 秒、3 秒）；第 3 次停在 `status.html`，错误码 `RENDERER_CRASH_LOOP`，主操作「重新加载工作台」。重载只换页面，不停止仍在运行的 `dsh` 服务；服务已退出时改走工作台重试。加载期间发生的渲染进程结束也走同一恢复路径，不会误判为致命启动失败。更新操作期间的结束先挂起，更新流程结束而应用未退出时立即重载。工作台持续无响应超过 15 秒时照常计时；窗口在前台立即弹出「继续等待」/「重新加载工作台」，不在前台则等窗口重新获得焦点再提示。提示打开期间页面恢复，两个选项都不再生效。挂起的渲染进程在用户选择重载后先被强制结束，再走同一恢复路径立即重载页面，服务不重启；强制结束标记在一个短等待后自行失效。状态页自身渲染进程结束只重载一次，避免状态页循环。`status.html` 带严格 CSP 与 `prefers-reduced-motion` 适配。
- **启动链路**：窗口与托盘先出现；更新检查随窗口发起、工作台启动前读取结论（命中强制更新不启动工作台；连续启动可复用 120 秒内的成功结论）；profile 核对与更新检查并行，同一次启动只做一次并保留到工作台门禁；命令行登记文件先于 Host 启动落盘，支持 `startup-cli` 的安装器在工作台加载后处理 PATH。正常重开只校验一次已安装底座整树，版本与配置核验共用一个隔离进程。Windows 安装更新时等待后台 PATH 操作释放锁后再交接安装器。Windows 在工作台加载后通知 Host 写入本机编译缓存。每次启动在工作台页面加载或失败后记一行 `startup.timing`（各阶段耗时，以及窗口首次显示的时刻 `windowReadyMs`）。登录 shell 按交互式登录读取（与终端一致），每次尝试至多 5 秒；它的答案加密留存给下一次启动（见下一条），`startup.timing` 的 `envSource` 记下本次用的是留存答案（`cache`）、本次询问（`live`）还是沿用图形进程环境（`fallback`）。企业登录、IAM 连通性诊断与升级模块在首次用到时才加载，开窗之前不解析。
- **登录 shell 环境留存**：应用数据目录下的 `shell-env-cache.bin` 与 `shell-env-cache.key`（均 0600）留存登录 shell 相对图形进程环境的差量，整份记录经 AES-256-GCM 加密，任何环境变量都不以明文落盘；密钥与密文同目录，不阻止同账户进程解密。同一 shell 路径、同一主目录、启动文件（zsh 与 bash 的各启动文件）未变且未超过 24 小时才使用；其他 shell 每次实时询问。用了留存答案的启动在工作台加载 5 秒后后台再询问一次，答案只留给下一次启动。用户从托盘「修复命令行工具」时先重新询问登录 shell；`HELUO_DESKTOP_REFRESH_ENV=1` 让本次启动照常询问。
- **原生无边框与跨平台菜单/托盘入口**：macOS 与 Windows 隐藏系统标题栏且不设壳自绘标题栏，内容视图铺满窗口，原生窗口控制按钮叠在内容上并由壳注入拖拽区与避让样式（macOS 侧栏上内边距 38px，该空间与窗口顶边 12px 整条为拖拽区，系统的双击在此缩放并还原；Windows 顶栏按 `env(titlebar-area-x)` 留空且不小于 144px）；Linux 沿用系统框架。macOS 提供本地化中文应用菜单（「小原 Work」等，保留系统原生 `role`），Windows/Linux 有托盘时不挂窗口应用菜单栏并在托盘提供「设置…」「关于 小原 Work」等对等入口，无托盘时以窗口「帮助」菜单兜底恢复、日志与关于入口。「设置…」通过工作台显式版本化契约 `window.__heluoDesktopCommand`（v1）触发并在不可用时禁用或弹窗提示。关窗仅隐藏窗口，托盘或菜单「退出」直接停服务后退出。
- **主窗口几何记忆**：正常态尺寸、位置与最大化标记写入 `userData/window-state.json`（schema 1，临时文件原子替换，0600），最小化与全屏几何不记录；启动时按连接显示器校验可见性（横跨多屏按最大交集选屏），不可见时回退主屏工作区并保留原尺寸偏好，启动回退与裁剪不覆盖已保存记录，仅真实移动、缩放或切换最大化才更新；最小化窗口与显示器热拔插不写入占位几何，归位应用最小宽高，Linux 仅恢复尺寸与最大化并交由窗口管理器放置。
- **桌面原生交互**：工作台提供本地化中文右键菜单（编辑/选区/外链/复制链接；生产不含「检查元素」，仅 `HELUO_DESKTOP_DEVTOOLS=1` 时开放）与缩放（`Cmd/Ctrl +`/`-`/`0`，范围 `[0.8, 1.5]`，写入 `preferences.json` 且不影响 IAM 认证窗口/状态页/更新浮层）；打包版托盘提供「开机自动启动」（默认开启，三平台 `--hidden` 静默启动驻留托盘，首启/强制更新/失败仍显窗）与「全局快捷键唤起」（默认关闭，`CommandOrControl+Shift+X`，冲突降级、退出注销）。
- **载荷 pnpm 与 store 自愈**：包操作统一经载荷 Node 运行载荷 `bin/pnpm.mjs`；壳先核对安装器 `CAPABILITIES`（缺少 `--pnpm-from-host` 或持久归档能力报 `INSTALLER_CAPABILITY_MISSING`），并通过 `--pnpm-store` 预检 + `--reinstall-on-store-mismatch` 授权清空恢复 store 错配。
- **密钥入库与明文清理**：安装器经 `embeddedScriptExec` 直接运行 `@heluo/forge-core-iam/bin/heluo-forge.mjs` 写入凭据库并清除匹配摘要的明文密钥；无法核验凭据绑定或旧标记缺消费证据时保留文件并在首启日志提示管理员核对。
- **内置运行时平台路径**：Windows 原地使用载荷不复制，macOS/Linux 首次调用复制到 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime`；载荷缺失或非本机构建报 `EMBEDDED_RUNTIME_MISSING`。
- **事件与首启日志**：事件日志写应用数据目录 `logs/shell-YYYY-MM-DD.log`（0600、保留 7 天，受 `HELUO_DESKTOP_LOG_LEVEL` 控制：`debug`/`info`/`warn`/`error`），首启与服务退出失败明细写 `logs/first-run.log`（两路输出各截尾至多 60 行 / 8 KiB）；全部日志抹除 URL 查询串/片段、`token=` 值与敏感键实值。

## DSH 0.4 升级状态门禁与离线回滚恢复

DSH 0.4 将默认 JSON 单文件存储 `<DSH_HOME>/storages/workspace.json` 与 `<DSH_HOME>/storages/schedule.json` 不可逆迁移至 `unit.version = 3`，且在 DSH 0.4 工作区中运行过的会话日志会写入 `environment/change` 事件。桌面壳与随包 CLI 共享的托管入口 `src/embedded-cli.mjs` 在 `loadStart` 计时与导入任何 DSH 模块前，先调用 `src/dsh-upgrade-state.mjs` 执行状态快照门禁：

- **自动快照与门禁失败封闭（Fail-Closed）**：仅覆盖 `heluo-desktop` 默认 JSON single-layout 存储文件（`workspace.json`、`schedule.json`）。若任一存在且 `unit.version < 3`，门禁先检查可用空间（不少于 `2 × 源字节 + 1 MiB`），在 `<DSH_HOME>/enterprise-archives/dsh-state/snap-<UTC时间戳>-<摘要前12位>/`（目录 `0700`、文件 `0600`）原子写入状态副本与 `manifest.json`（`heluo-dsh-state-backup/1`），逐文件复核字节数与 SHA-256 后更新 `current.json`（`heluo-dsh-state-current/1`），最多保留最近 3 份完整快照且永不删除当前指针引用项。相同源摘要二次启动直接幂等复用；若文件畸形、单元名不符、含符号链接或空间不足，立即向 stderr 输出 `UPGRADE_STATE_FAILED <code>: <message>` 并退出，绝不导入 DSH，桌面壳识别后转入本地 `status.html` 呈现错误说明。
- **离线状态恢复与回滚顺序**：`--prepare-desktop-rollback` 保持受管插件归档职责，不承担状态快照或旧版应用备份。需回退至 DSH 0.3 旧版应用时，发行渠道须提供上一旧版正式安装包，并按固定顺序执行：
  1. 完全退出当前 DSH 0.4 小原 Work 应用并确认后台 Host 已停止；
  2. 使用当前仍安装的 DSH 0.4 应用随包维护安装器恢复升级前状态快照（自动将当前 v3 活动文件移入 `enterprise-archives/dsh-state/restore-before-<时间戳>/storages/` 并留下 `restore-receipt.json`）：
     - **源码工作区**：
       ```sh
       node scripts/init-enterprise-plugin.mjs --restore-dsh-state <快照目录绝对路径> --profile heluo-desktop --maintenance --json
       ```
     - **已安装 macOS 应用**（将 `FORGE_APP` 设为应用绝对路径）：
       ```sh
       ELECTRON_RUN_AS_NODE=1 "$FORGE_APP/Contents/MacOS/heluo-forge-enterprise" \
         "$FORGE_APP/Contents/Resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
         --restore-dsh-state <快照目录绝对路径> --profile heluo-desktop --maintenance --json
       ```
     - **Windows**（在原 profile 所属用户的 PowerShell 中，将 `$ForgeAppDir` 设为当前应用安装目录）：
       ```powershell
       $PreviousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE
       try {
           $env:ELECTRON_RUN_AS_NODE = '1'
           & (Join-Path $ForgeAppDir 'heluo-forge-enterprise.exe') `
             (Join-Path $ForgeAppDir 'resources\enterprise-assets\installer\init-enterprise-plugin.mjs') `
             --restore-dsh-state <快照目录绝对路径> --profile heluo-desktop --maintenance --json | Out-Host
       } finally {
           $env:ELECTRON_RUN_AS_NODE = $PreviousElectronRunAsNode
       }
       ```
     - **Linux**（将 `FORGE_BIN` 设为已安装应用二进制绝对路径）：
       ```sh
       ELECTRON_RUN_AS_NODE=1 "$FORGE_BIN" \
         "$(dirname "$FORGE_BIN")/resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
         --restore-dsh-state <快照目录绝对路径> --profile heluo-desktop --maintenance --json
       ```
  3. 确认输出 `"status": "dsh-state-restored"` 后，从发行渠道重新安装上一 DSH 0.3 应用并启动。
- **保护边界与残余限制**：
  - **会话历史边界**：自动快照不包含 `<DSH_HOME>/sessions` 会话日志、凭据或缓存；回退后未在 DSH 0.4 工作区运行过的历史会话可被旧版正常打开，在 DSH 0.4 运行过的会话因含 `environment/change` 记录会被旧版拒绝。需要全量会话可回退的用户须在首次启动新版前自行备份 `<DSH_HOME>/sessions`。
  - **产品入口与配置边界**：门禁仅保护通过随包 `embedded-cli.mjs` 启动的桌面壳与企业 CLI；直接使用外部第三方 `dsh`、其他 Host 进程、共享同一 `$DSH_HOME` 的其他 profile 或自定义非 JSON single-layout 存储后端不在自动门禁范围内。用户自定义 `cordis.patch.yml` 或第三方插件中的已移除配置键（如 `compactionRetries`、旧 `connection.authentication`/`remote.workspaceFiles`、非默认 `executionMode`、失效 `modelOverrides`）不自动静默改写，由宿主校验提示管理员显式修正；多用户共享 POSIX 主机上建议设置 `umask 077` 或在 `0700` 私有目录内运行工作区，以收敛新建文本文件默认 `0644` 请求权限的可见范围。

## 未验证项

以下项全部收口前，CI 草稿产物不进入正式对外分发：

- **Windows / Linux 真机闭环**：Windows x64 端到端安装（含 NSIS 静默参数、载荷 Node+pnpm 首启、`heluo-desktop` 独占 profile 与 30810 端口、服务启动超时根因复核、事件/首启日志、`node:sqlite` 凭据复核、无边框按钮避让与窗口交互），以及银河麒麟双架构 `.deb` 与托盘可用性。
- **内置运行时跨平台与 Office 瘦身**：Windows 标准库 `python312.zip` 导入与虚拟环境、Windows 原地载荷升级文件占用、Office 引擎裁剪 9 个 GUI 目录后的 docx/xlsx/pptx 逐项转换比对、签名构建下的 Mach-O 处理。
- **企业环境与合规收口**：真实企业 IAM 与网关联调、带正式品牌配置的员工包验证、固定端口 `30810` 被遗留子进程占用时的 `PORT_CONFLICT` 现场恢复，以及第三方再分发许可书面结论。
- **桌面壳实机探针补齐**：macOS 上真实工作台页面（非合成页）的红绿灯避让、顶边双击、浅色外观与窗口拖动，以及 Windows 上的顶边双击；状态页「一键诊断」在真实 Electron 壳与企业 IAM 不可达场景的实机取证。
- **升级链路的真机对照**：块级差分的请求数与耗时、断点续传（目标更新源对安装包返回 `Accept-Ranges: bytes` 与 `ETag`）、下载中的进度与取消、Windows 任务栏进度，目前只有离线用例，目标内网更新源与成品包上待验；发布脚本是否在清单中写入更新摘要 `releaseNotes` 待确认。
- **启动耗时的真机对照**：启动链路并行化后首启与日常启动在目标终端的实际耗时（成品包、三平台、企业内网更新源与 IAM）尚无改动前后的对照，已有离线用例与 macOS 隔离 Host 记录。取证读事件日志的 `startup.timing`、`cli.path`、`runtime.cache-flush` 与首启日志的分步耗时，字段边界见[日志说明](../../docs/design/services/desktop-shell/04-observability.md)。
- **登录 shell 环境留存与按需加载的真机表现**：装有 nvm、conda、oh-my-zsh 的机器上命中留存答案时的 `envMs` 前后对照，启动文件之外的变化滞后一次启动的体感，托盘修复重新询问的等待，以及 Windows 冷盘与 Defender 扫描下开窗前解析量的变化。目前只有离线用例与本机探针（命中路径亚毫秒级；本机 Electron 44.7.0 下开窗前整图导入约 6.5ms 降到约 3.3ms，暖盘缓存、未打包运行）。取证读同一台机器连续两次启动的 `startup.timing`（`envMs`、`envSource`、`windowReadyMs`）。
- **主窗口几何记忆的真机验收**：Windows、macOS 与 Linux 真机上 `unmaximize` 事件与窗口几何的时序、最大化状态下拔掉所在显示器、外接屏热拔插与 125%/150% DPI 切换，以及 Windows 上 `renameSync` 覆盖已存在文件的语义；目前只有离线用例。
- **跨平台菜单命令模型与设置契约的真机验收**：macOS 原生中文菜单与工作台 `window.__heluoDesktopCommand`（v1）「设置…」实机联调，以及 Windows/Linux 托盘设置/关于入口与无托盘「帮助」菜单兜底；目前只有离线用例。
- **屏幕采集的真机验收**：Windows 与银河麒麟上壳自绘选择器的出现、来源列表（麒麟 Wayland 下可能取不到来源）与选定后的观看；成品安装包内 macOS 15 及以上系统选择器的接管、macOS 15 以下的系统授权弹窗。目前只有 macOS 15.6 上走壳选择器的实机探针（把系统版本设为 macOS 14）与离线用例。
- **桌面原生交互的真机验收**：macOS/Windows 登录项与 `--hidden` 参数传递、Windows `titleBarOverlay` 在缩放倍率下的布局、银河麒麟/UOS 的 XDG 自启与托盘勾选、全局热键在目标桌面的注册/冲突/退出注销；目前只有离线单测与装配用例。

## 验证

```sh
# 离线单元测试
node scripts/link-workspace.mjs
pnpm --filter @heluo/forge-desktop test

# 仓库根暂存与构建-壳契约测试
node --test tests/stage-primary-runtime.test.mjs tests/zip-archive.test.mjs tests/desktop-shell-contract.test.mjs

# 实机探针（无需员工包与 dsh）
services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs
services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-display-capture-probe.mjs
node scripts/probe/run-primary-runtime-probe.mjs --resources <暂存目录>
```
