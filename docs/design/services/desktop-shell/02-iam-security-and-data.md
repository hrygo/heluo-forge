# 桌面壳内企业认证、权限、凭据与数据

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025B |
| 文档名称 | 桌面壳内企业认证、权限、凭据与数据 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-24 |
| 门禁 | G2 |

> 所属主设计：[河洛桌面壳详细设计](../desktop-shell.md)（CORP-DSH-DESIGN-025）。承接原「壳内企业认证」与 §6 权限、凭据与数据。
> 维护约定：日常功能或修复 PR 直接更新本文件对应条目，**无需递增版本号或修改主文档日期**；版本号仅在里程碑归档或架构大改时统一递增。

## 壳内企业认证

壳启动内嵌 Host 时向子进程环境传入 `HELUO_IAM_DESKTOP=1`：该变量只表示 Host 运行在桌面壳内，是 Host 挂载壳 IPC 通道（`ctx.iam.openTrusted`）与随包遥测门控的依据，不切换登录形态——桌面壳是唯一登录形态。工作区主框架通过同源固定路径发起认证，壳消费该动作并以工作区已有的宿主会话调用 IAM 管理接口；`POST /api/forge-iam/sign-in` 只由壳携带 `x-forge-iam-desktop: 1` 发出。授权页在主窗口所拥有的认证窗口内显示，使用独立的内存浏览会话。授权页与同源 MFA 默认使用 HTTPS。受信员工包可固定放行单个 HTTP 认证 origin，合成验收可显式开启字面回环 HTTP。本机回调只放行本次授权地址与状态。认证视图采用 Electron 渲染进程沙箱。额外窗口、下载、外部协议及超出许可范围的认证导航会终止本次尝试。

主窗口持有可调整大小的非模态认证窗口。macOS 与 Windows 按主窗口所在显示器的工作区居中，Linux 由窗口管理器放置，尺寸与位置全程使用 DIP。首选 1180×840 并保留 80 DIP 余量，最小 880×640。工作区不足时以工作区为上限，跨屏后按实际客户区重新布局。正常窗口的尺寸写入 `userData/iam-window-size.json`（schema 1，临时文件原子替换），最大化、最小化和全屏几何不记录；记录缺失、损坏或版本不符按无偏好处理，写入失败只记受控错误码，不影响登录。

工具栏由壳自绘，占 52 DIP，保持 100% 缩放。认证视图采用响应式布局，视口宽度随客户区变化，超过 1440 DIP 时以 1440 DIP 居中。客户区宽度达到 1024 DIP 时按 100% 显示，更窄时等比缩小，倍率下限为 0.8。窗口尺寸变化、主框架导航提交及加载完成后应用倍率。缩小时先应用倍率再更新视图边界，放大时先更新边界再应用倍率，以免两项更新分帧生效时视口掉到桌面断点以下。目标 IAM 的可读宽度、表单与二维码验收按 [PLAN-037](../../../plans/2026-12-05-desktop-iam-presentation.md#42-实施与验证出口) 执行。

工具栏按阶段显示「正在准备企业登录」、平台名和校验后的授权站点 `origin`，或「本机回调」。例如「统一身份认证平台 · https://iam.corp.example」。站点信息含协议、主机与可选端口，排除路径、查询串和片段。HTTPS 显示锁图标，HTTP 标注「未加密」。平台名默认「统一身份认证平台」，随包统一配置文件 `enterprise-config.json` 的 `config.desktop.presentation.iamDisplayName` 可覆盖该名称。构建期由发布配置文档的 `common.desktop.iamDisplayName` 设置，该段缺失或值不合规时使用默认名。工作台启动时，平台名、HTTP 策略、可用的更新配置与命令行修复共用一次员工包完整性校验。校验异步执行、摘要按流读取并有界并发，主进程在哈希期间仍可绘制窗口与状态页。同一启动内按包目录与清单摘要单飞复用；重试首启、重置桌面配置与用户主动发起的命令行修复丢弃已有答案后重新校验。校验失败仍以 `ASSETS_INVALID` 拒绝，候选目录不存在仍为 `ASSETS_NOT_FOUND`，安全边界不变。

主进程在工具栏加载后写入状态，保留其内容安全策略与取消动作校验。认证页面保持 IAM 提供的内容。状态写入成功且尝试仍活跃后加载授权页，窗口关闭或过期后到达的结果丢弃。目标就绪日志仅记录授权站点 `origin`，尝试结束日志记录终态。

同源 IAM 页面显示密码和 MFA 校验结果，用户可在原窗口重试。认证窗口使用 Host 返回的授权截止时间。Host 完成校验并提交授权后，认证窗口关闭；未保留登录会话时一并清理其浏览数据。Host 回调错误页在认证窗口中显示处理指引。认证视图或工具栏聚焦时，可单独按 Escape 关闭；工具栏的取消按钮和窗口关闭共用这一处理。关闭、超时或拒绝导航时，壳通过 Host 取消本次授权并释放视图。主窗口聚焦时由工作台接收焦点并处理更新提示，重复点击受信登录入口时聚焦现有认证窗口。回调已由 Host 处理时，壳根据 Host 返回的终态决定提示。安装更新和等待 Host 停机期间，壳拒绝新的认证请求。桌面授权单独存放在本机凭据库（记录 `heluo-iam/desktop-session`）；升级不改记录键，已登录的桌面会话升级后保持登录。认证窗口所有权和 Chromium 分区约束适用于应用交互，运行于主进程的同权代码仍具有宿主权限。

企业环境启用以现有 IAM 页面、MFA 终点及会话注销边界的实机结果为准。应用使用独立的本地 Cookie 和凭据记录，IAM 决定服务端会话的建立、续期和撤销。原生 OAuth 的嵌入式授权限制见 [RFC 8252 §8.12](https://www.rfc-editor.org/rfc/rfc8252.html#section-8.12)。

员工包开启会话保留（随包统一配置文件 `enterprise-config.json` 的 `config.desktop.iam.sessionReuse` 为 `true`，构建期由发布配置文档的 `common.desktop.iam.sessionReuse` 设置）时，认证窗口改用进程内固定的内存分区 `forge-iam-session`：同一进程内的认证窗口与受信窗口共用这一个 `Session`，身份平台在其中写下的 Cookie 对下一个窗口可见。分区不带 `persist:`、不写盘，进程退出即失效；认证成功或本进程已有保留会话时，取消、失败或超时不再清理分区；本进程尚未成功保留会话时，取消、失败或超时丢弃该次尝试留在分区中的数据。分区的处理器只注册一次，按请求所属的 web contents 分发到各窗口自己的守卫，追溯不到守卫的请求一律拒绝。子资源按地址白名单与本机地址判定 Fail-Closed：无法解析、含凭据、非明确放行协议，以及回环字面量、回环别名、通配本机名与 IPv6 映射形式都会被拒绝，除非该地址的 origin 正是窗口自身页面所在的 origin。未开启时每次尝试使用独立分区并在结束时清理，行为不变。

壳内登录成功时，壳从宿主的当前会话接口读取登录员工的主体并锁定；该读取失败或不可用时，由状态推送流的首个非空主体补全。保留的会话只在宿主报告下列情形时释放，壳不另设计时器：宿主的状态推送流（`GET /api/forge-iam/events`，壳以工作区会话订阅）报告员工已登出或无配置、`IAM_CLIENT_AUTH_CHANGED`，或所报主体与锁定的登录主体不一致。释放按单飞合并，并发调用共享同一次释放；释放时先记事件，再逐个结束展示在该会话里的全部窗口（单个窗口通知失败不跳过其余窗口与清理），清空分区的存储与缓存、断开连接并停止订阅。清理进行中的新登录与受信窗口等待清理完成后才使用分区；下一次壳内登录成功后重新保留。令牌过期与宿主不可达不释放：宿主仍持有该员工的会话，Cookie 的有效期由身份平台决定。免密窗口因此是进程存活与服务端票据有效期的交集；共享终端的暴露由操作系统锁屏策略与 IAM 侧有效期约束，壳不设空闲超时、定时清理或绝对上限。

受信打开是底座在宿主内向插件提供的能力 `ctx.iam.openTrusted({ pluginId, url, reason })`：插件自己的授权页需要企业统一登录时调用，壳在保留的会话中打开该地址的窗口，用户不必再次输入企业账号。调用经子进程 IPC 句柄上的通道 `heluo-desktop-iam/1` 到达壳：请求为 `{ type: 'open-trusted', id, pluginId, url, reason }`，答复为 `{ type: 'open-trusted-result', id, opened, origin | code }`。壳在开窗之前依次判定，任一不成立即拒绝，不开窗口，也不交给系统浏览器：会话保留未开启（`TRUSTED_OPEN_UNAVAILABLE`）、请求不良构（`TRUSTED_REQUEST_INVALID`）、员工包没有为该插件登记（`TRUSTED_PLUGIN_UNKNOWN`）、地址不是不含凭据的绝对 http(s) 地址或超过 8 KiB（`TRUSTED_URL_INVALID`）、地址的 origin 不在该插件的登记内（`TRUSTED_ORIGIN_NOT_ALLOWED`）、壳在本进程内尚未成功登录而不认识身份平台（`TRUSTED_SESSION_UNAVAILABLE`）。窗口无法就绪时答复 `TRUSTED_WINDOW_FAILED`，具体原因只进事件日志。底座在发送之前另做判定：只在桌面形态且有通道时发送，员工会话经 `getPrincipal()` 当场确认否则以 `IAM_NOT_SIGNED_IN` 拒绝，请求形状不合以 `IAM_TRUSTED_OPEN_INVALID` 拒绝；壳的拒绝码映射为 `IAM_TRUSTED_OPEN_*` 错误码抛出，其中「未开启」与「无会话」对插件同为 `IAM_TRUSTED_OPEN_UNAVAILABLE`，插件按没有该能力处理并走自己的既有路径。

受信来源只有三类：员工包为该插件登记的伙伴 origin、壳自己上次成功登录时观测到的身份平台 origin、员工包为该插件登记的回调地址。前两类按精确 origin 匹配，不做通配与子域匹配；回调地址按 origin 加路径匹配，查询串归协议（授权码与 state 不参与匹配），不允许片段。身份平台的 origin 只取壳自身登录的观测值，不由插件给出。登记写在随包统一配置文件的 `config.desktop.iam`（`trustedOpenOrigins` 与 `trustedOpenCallbacks`，每个插件一组），构建期由发布配置文档的同名键以 `插件包名=地址` 的列表给出，与员工包摘要清单同信任链；壳不读运行时可在本机修改的 profile 配置。两项登记作为一个整体判定，任一项不合形状即整体按未登记处理；`allowedHttpOrigin` 与 `sessionReuse` 各自独立判定，登记无效不放宽它们，也不影响它们。回调地址须为回环字面量（`127.0.0.1` 或 `[::1]`）、固定端口与非根路径，不带查询串与片段，使用受信打开的插件因此须使用固定回调端口。老壳读到新键会忽略，插件得到「无可借用」后退回自己的既有路径。

受信窗口是独立窗口，复用认证窗口的壳自绘工具栏与沙箱视图。工具栏显示当前提交页面的 origin 与传输是否加密：身份平台的页面显示平台名，其余页面（包括初始加载中的伙伴站点）显示「企业账号授权」。视图只允许主框架导航到该插件的登记 origin、身份平台 origin 与回调地址；登记 origin 与身份平台允许任意 HTTP 方法的同源表单提交，回调仅允许 `GET`。子框架只允许登记 origin；额外窗口、下载、设备权限与越界请求一律拒绝并结束窗口（`blocked`）。视图提交到回调地址即自动关闭（`callback`）；取消按钮、Escape 与关窗为 `cancelled`，会话被释放时为 `released`。壳不理解插件的协议，不读取授权码；插件只得到「窗口已打开」与 origin，得不到 Cookie、令牌或分区句柄。窗口缺少仍在运行的主窗口时不创建窗口并按 `TRUSTED_WINDOW_FAILED` 拒绝；工具栏就绪前会话已被释放时按 `TRUSTED_SESSION_UNAVAILABLE` 拒绝。

`pluginId` 是调用方对自己的称谓。同一进程内同权代码可以报任何名字：壳对它的核对服务于审计归属与防止笔误，并让「某插件在某时刻打开了某 origin」这条记录有所指，不构成准入证明。这些检查守住的是窗口去的地址，守不住的是谁报了插件名。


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
| 渲染进程权限 | 权限**检查**一律拒绝，只放行应用内容视图主框架的 `clipboard-sanitized-write`，页面须为已完成加载的同源回环工作台或当前壳自带的状态页文件。权限**请求**在此之外只多放行一类：已完成加载的同源回环工作台主框架的屏幕采集（`getDisplayMedia`，Chromium 报 `media` 且 `mediaTypes` 为空列表）。摄像头与麦克风（同一权限字符串，`mediaTypes` 列出所请求的设备）、读取剪贴板、子框架、其他视图与企业认证会话的权限请求均拒绝。检查报文不带媒体清单，分不出屏幕与摄像头，所以检查处理器不授予任何媒体。引导页、工作台、更新浮层与屏幕选择器均不配置 preload | 随窗口 | 写入被拒绝时由当前复制入口处理。诊断页选中文本供手动复制 |
| 屏幕采集 | 工作台主框架可发起屏幕采集（放行口径由项目负责人于 2026-12-25 确认）。请求依次经两道：权限请求处理器判「屏幕采集且来自可信主框架」；采集请求处理器（`display-capture.mjs`）再判请求帧是工作台主框架、来源等于受信 origin（按 URL 规范化后比较）、带用户手势、请求了画面、且没有别的请求正在答复，任一不成立即回绝（`NOT_READY` / `NO_FRAME` / `NOT_MAIN_FRAME` / `ORIGIN` / `NO_GESTURE` / `NO_VIDEO` / `BUSY`）。放行后只交付用户选定的一个屏幕或窗口的视频，从不交付音频。macOS 15 及以上以 `useSystemPicker` 注册，由系统选择器接管：此时壳的处理器不被调用，帧与来源仍由权限请求处理器判定，选择由用户在系统选择器里完成；其余平台与 macOS 15 以下用壳自绘选择器（`display-picker.mjs`，首次需要时加载）：零 preload、模态子窗口、严格内容策略，来源名称经 `executeJavaScript` 以文本下发，页面只以自身文件的页内片段应答（`#heluo-pick-<序号>`、`#heluo-pick-cancel`、`#heluo-pick-settings`），Esc 与关窗即取消。macOS 15 以下若系统已拒绝屏幕录制（`denied` / `restricted`），选择器改为给出系统设置指引并回绝（`SCREEN_NOT_ALLOWED`）。同一时刻只答复一个请求；页面消失、窗口关闭或壳退出时在途请求以「无画面」收尾，主窗口销毁时注销处理器 | 一次请求期间（从到达到用户选定或放弃） | 页面得到拒绝（`AbortError`），由调用方按「已取消」处理。日志只记事件与原因码（`window.display-capture`：`asked`、`refused`、`granted via=shell-picker`、`cancelled`、`failed`），不记来源名称与缩略图 |
| 全局导航与 `mailto:` 外放边界 | `classifyTarget` 全局作用于主窗口内容视图的 `will-navigate`、`will-redirect` 与 `setWindowOpenHandler`（覆盖全部插件与 DSH 内容，不限于邮件正文）。仅放行本机回环同源页面（`load`）、无内嵌凭据的普通 `http(s)` 外链（`external`，交系统浏览器）以及通过 `isSafeMailtoTarget` 严格白名单校验的 `mailto:` 链接（`external`，交系统默认邮件处理器）。`isSafeMailtoTarget` 威胁模型约束：总长 ≤512 字符、禁控制字符/反斜杠/`#`、1–10 个合法格式收件人邮箱、查询参数仅允许 `subject`/`cc`/`bcc`/`body`（`cc`/`bcc` 同样限制 1–10 个合法邮箱，拒绝 `attach=` 等附件/命令注入参数）；`file:`、`data:`、`javascript:`、任意自定义协议、含凭据 URL 及桌面认证回调/遗留 OIDC 授权地址一律 `block` | 随窗口导航 | 命中 `block` 时直接阻止加载并记脱敏日志，不唤起外部程序 |
| 壳内登录会话的保留 | 员工包开启后，认证窗口与受信窗口共用进程内的一个内存分区（`forge-iam-session`，不带 `persist:`），身份平台的 Cookie 在其间可见；不写盘。释放只由宿主的状态推送流触发：员工登出、客户端认证变化或主体变化。壳不设本地过期 | 进程存活；登出、切换账号或客户端认证变化时清空 | 保留未开启时每次尝试独立分区并在结束时清理；推送流断开后隔 2 秒重开，宿主重启后按其当前状态重新判定 |
| 员工包的信任模型 | 摘要校验证明包与其写出时一致，不证明来源：清单文件与摘要清单不带签名，能改写包的人同样能改写它们。壳自身的代码与包在同一安装目录、受同一保护，所以完整性由分发渠道与安装位置守护。不做签名验签：验签公钥若随包或随壳交付，不构成外部信任锚；安装包签名与公证是本计划的非目标 | — | 见 §8 |
| 内网更新源的信任模型 | HTTPS 与清单验签都是可选项：验签公钥未配置时不验签，清单只提供 SHA-512，它与安装包同源，只防损坏、不防冒充；内网 `http://` 由打包人员显式开启并随包记录。两项都不启用时，更新来源的真实性由内网更新站的写权限与网段安全守护——能改写更新站或同网段流量的人，可以向所有检查更新的员工电脑推送任意安装包 | — | 2026-12-02 负责人裁决企业内网采用 `http://` 且不验签，上述风险已知悉；见 [CORP-DSH-PLAN-026 §4.2](<../../../plans/2026-11-19-desktop-bundle-packaging.md>) |
| 企业资产的路径 | 摘要清单列出的每个路径都必须是包内的普通文件；任一级是符号链接即拒绝，否则校验会落到包外的文件上，该文件随后还会以包内身份被使用 | — | `ASSETS_INVALID` |
| 密钥文件 | 完整性校验允许已处理的密钥文件缺失：`secrets/` 里清单列出的文件可以不在，清单文件与清单未列的文件不行。四端随包小原归档单独校验，其他必需清单文件缺失即拒绝 | 源文件按 §7 的交付条件处置 | 首启失败，按原文件与日志核对后重试 |
| 随包 pnpm | dsh 的每次包操作（首启安装、应用内安装插件）都由载荷的 Node 运行载荷的 `bin/pnpm.mjs`，不查找 PATH 上的 pnpm，也不改写用户包管理器配置；pnpm 的全局目录与 store 沿用用户设置。受管底座的包操作保护限于该 Host 进程及目标 profile。包脚本若需要 PATH 上的 `node`（例如原生插件构建），不在载荷 pnpm 的覆盖范围内 | 随应用（载荷内） | 缺失即拒绝启动（`EMBEDDED_RUNTIME_MISSING`） |
| 安装器能力 | 按员工包安装器声明传参；`--pnpm-from-host` 是硬前提。支持 `--maintenance` 时，仅由尚未启动或已确认停止自有 Host 的壳调用；配有研发制品时用 `--engineering` 交给受支持的安装器。桌面壳维护 `heluo-desktop` 时，安装器须同时声明 `maintenance` 和 `desktop-xiaoyuan` 才会收到小原装配请求。安装器声明 `defer-cli` 与 `timings` 时，首启请求延后命令行登记并带回各步耗时；同时声明 `split-cli-registration` 时，安装器在返回 `deferred` 前发布登记文件，只把 PATH 暴露留给壳；旧安装器不接收这两项，照旧自行登记、不带耗时。声明 `defer-toolchain` 时桌面首启延后研发 CLI 工具链对账至工作台加载后执行；声明 `runtime-patch` 且员工包安装器与 `app.asar` 内随包核验器逐字节一致时传入 `runtimePatch` 合并校验门禁。受管离线包操作隔离用户 npm 配置：profile 无 registry 依赖时用空配置与哑源，存在 registry 依赖时临时配置只保留默认与 scoped registry 行并保持 `offline=true`；缓存缺失报 `PROFILE_OFFLINE_META_MISSING`，留存可恢复锁时按 `INSTALL_FAILED` 提供重置并重试。历史安装器不接收它未声明的参数，不按底座契约 v1 计入受管证据 | 随员工包 | `INSTALLER_CAPABILITY_MISSING` 或 `FIRST_RUN_FOUNDATION_UNVERIFIED`，保留配置并提示检查配套制品 |
| 内置运行时的位置 | `DSH_PRIMARY_RUNTIME` 由壳在合并完继承环境之后设置，并从 GUI 与登录 shell 两处继承的环境里剥离：用户 shell 配置里的同名值到不了 `heluo-desktop` profile，到达子进程的只有应用随包的那一份。壳不读载荷内容；Windows 上上游工具在原处使用载荷，macOS 与 Linux 上首次调用时复制到 `DSH_HOME` 下 | 随应用；macOS 与 Linux 的安装副本随 `DSH_HOME` | 缺失、清单不可读或目标不符时拒绝启动（`EMBEDDED_RUNTIME_MISSING`） |
| 登录 shell 环境 | 合并进子进程的环境是用户自己的环境，与在终端运行 dsh 相同，不构成安全边界。壳只剥离会改变内嵌运行时工作方式的 Node 与 Electron 开关，以及内置运行时的位置变量。库注入类变量（`LD_PRELOAD`、`DYLD_*` 等）保留：企业的终端管控常经它们注入，剥离会让内嵌运行时脱离企业自身的管控，而用户 profile 本身就是可执行代码 | 随用户环境 | — |
| 登录 shell 环境缓存 | 应用数据目录下的 `shell-env-cache.bin` 与 `shell-env-cache.key`，均仅所有者可读写（0600）。留存的是登录 shell 相对图形进程环境的差量，整份记录经 AES-256-GCM 加密，密钥是同目录下随机生成的 32 字节文件，以认证标签绑定；任何环境变量都不以明文落盘。差量全量留存，不做按名字过滤：命中缓存的启动，子进程环境与实时询问一致。密钥与密文同处一个目录，不阻止同账户进程解密，作用是让被单独复制、转发或索引的缓存文件不泄露终端环境，与 forge-credentials-keychain 的「值级加密 + 0600 密钥文件」同一口径。采用条件：同一 shell 路径、同一主目录，启动文件（zsh 的 `/etc/zshenv`、`/etc/zprofile`、`/etc/zshrc`、`/etc/zlogin` 与 `ZDOTDIR` 下的同名文件；bash 的 `/etc/profile`、`/etc/bash.bashrc` 与主目录下的 `.bash_profile`、`.bash_login`、`.profile`、`.bashrc`）的修改时间与大小均未变，且留存未超过 24 小时。只为 zsh 与 bash 留存，其他 shell 每次实时询问。`HELUO_DESKTOP_REFRESH_ENV=1` 让本次启动照常询问登录 shell，答案照旧留存 | 随应用数据 | 读不到、解不开、被改动、过期或启动文件已变，即实时询问；留存写不进不影响启动；应用退出时尚未开始的重新询问被丢弃，进行中的被终止 |

**Linux DEB 凭据交付**。两种架构的 DEB 都保留加密的密钥交付：`secrets/` 清单与它列出的密钥文件，或旧包里 IAM 客户端密钥的那两个文件。包管理器写入的文件归 root 所有，运行桌面壳的账号删不掉，所以交付位于系统包内时，桌面壳让安装器把密钥写入凭据库后不删除原文件（[#833](https://github.com/hrygo/heluo-forge/issues/833)）。打包工具在复制文件时把读权限放开给同组与其他用户，安装后的密文普通账号读得到；这是从固定版本的打包工具源码读出的，成品里的属主与权限尚未在目标机核对。只有旧的明文交付（`heluo-client-secret/1`）在暂存时被剔除，这时暂存的员工包清单改记 `clientSecretEmbedded: false`。写出回执时逐项核对成品：清单与暂存的员工包一致，密钥文件恰好是清单列出的那些，且都是加密信封；回执照暂存的员工包清单声明 `clientSecretEmbedded` 与 `secretEmbedded`。默认目录由包管理器维护，普通用户完成首启和 profile 安装。应用重装会把密钥文件解回安装目录：交付里有 IAM 客户端密钥时，桌面壳用插件自己的命令行确认它仍在凭据库里之后，删除这次交付的全部密钥文件；确认不了就保留，并提示管理员核查。交付里没有 IAM 客户端密钥时没有这条确认命令，重新解回的密文文件留到下一次首启安装，由安装器核对后删除。清单的形态见[企业配置声明与读取机制 §7.3](../../../architecture/enterprise-config.md#73-密钥清单与预置)，不随包交付的密钥见[管理员预置与轮换](../../../../packages/forge-core-iam/docs/credential-access.md#9-管理员预置与轮换-iam-客户端密钥)。
