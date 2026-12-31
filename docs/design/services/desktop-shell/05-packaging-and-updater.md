# 桌面壳打包、升级与回退

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-DESIGN-025E |
| 文档名称 | 桌面壳打包、升级与回退 |
| 版本 | V0.8.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | DSH 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2026-12-29 |
| 门禁 | G2 |

> 所属主设计：[河洛桌面壳详细设计](../desktop-shell.md)（CORP-DSH-DESIGN-025）。承接原 §11 打包、升级与回退及 §11.1 应用内升级交互。
> 维护约定：日常功能或修复 PR 直接更新本文件对应条目，**无需递增版本号或修改主文档日期**；版本号仅在里程碑归档或架构大改时统一递增。

## 11. 打包、升级与回退

| 项 | 值 | 用途 |
|---|---|---|
| appId / bundle id | `com.heluo.forge.enterprise` | 应用唯一标识与 macOS `CFBundleIdentifier` |
| Windows 升级 GUID | `3fa730a8-e95c-45dc-9724-c525f3654136` | NSIS 升级识别 |
| productName | `Heluo Forge Enterprise` | 可执行文件、安装目录与 app bundle 名 |
| 可执行文件名 | `heluo-forge-enterprise` | 可执行文件、deb 包名与 `StartupWMClass` |
| 显示名 | 小原 Work（`displayName`）、XiaoYuan Work（`displayNameEn`） | 窗口与托盘、Windows 安装列表及快捷方式和 Linux desktop entry 使用中文，macOS Finder 按语言显示 |

macOS 包的 `Contents/Resources/brand/` 提供 16×16 px 的 `tray.png`，以及带 `@2x` 后缀的 32×32 px Retina 切图。Electron 从同目录加载两个分辨率，菜单栏图像的逻辑尺寸为 16 pt。Windows 与 Linux 的 `tray.png` 使用 256×256 px 切图。暂存按目标平台选取切图，对照品牌 `manifest.json` 校验字节数和 SHA-256，并检查像素尺寸。

NSIS 安装向导由 electron-builder 读取 `productName`。安装器从旧版安装记录读取既有快捷方式名称，并按当前展示名生成新快捷方式。macOS 打包钩子将基础 `CFBundleDisplayName` 设为实际 .app 基名，并用 `InfoPlist.strings` 为英文、简体和繁体中文环境设置 Finder 显示名。旧身份记录缺少英文字段时沿用该记录的中文显示名。展示兼容与验收按[产品品牌与员工体验规范 §5](../../../architecture/product-brand-and-employee-experience.md#5-交付兼容与验收)执行。平台实测项见[启动旅程方案 §1.1](../../../plans/2026-12-01-app-launch-journey-and-ux-upgrade.md#11-小原办公员工入口统一实施方案)。

本模块不是 DSH 插件。清单里的 `engines.dsh` 是仓库检查器对服务清单的要求，取值与内嵌运行时的锁定版一致；对宿主版本的约束由内嵌的锁定版运行时本身承担。清单只在 devDependencies 精确钉 `electron`（`44.11.5`）与 `electron-builder` 两个构建期工具，不声明运行时依赖；仓库的离线检查不安装依赖，用例也不需要它们。构建入口是计划 §4.0 的统一构建：`scripts/stage-desktop-payload.mjs` 按 `runtime-lock.json` 核验并暂存 dsh 与员工包（员工包携带企业 CLI 启动器时，在保持源多平台员工包不变的前提下，桌面暂存副本只保留当前目标平台的启动器二进制，删除其余平台文件与空目录，同步重写暂存 `employee-manifest.json` 与 `SHA256SUMS` 并经 `inspectEmployeePackage` 复验；`first-run.mjs` 同时接受完整四平台员工包与单平台桌面暂存包），闭包在安装后收敛——裁掉外平台 `prebuilds/`；只留目标的一个 Office 引擎，kit 为目标声明了原生引擎就只留原生，否则只留 WASM，声明的引擎缺失即拒绝暂存；留下的原生引擎另去掉发布者随二进制附带的 `sources/`，Windows 布局的引擎再去掉 `program/share` 下只服务图形界面的九个目录（菜单与工具栏定义、设置向导、主题、调色板、iOS 主题定义、分类策略、Glade 与标签模板），Calc 的数字转文本数据保留，影响转换结果的目录不动，清单对不上即拒绝暂存、一个都不删，并在 `resources/THIRD-PARTY-SOURCES.txt` 写明引擎源码所在的 npm 包与目录（引擎是 MPL-2.0 的 LibreOffice 带修改，分发时须告知源码的取得方式）；Windows x64 目标随后将裁剪后的 `libreoffice-kit-win32-x64` 打包为单一归档 `resources/office-engine/libreoffice-kit-win32-x64.tar.zst`（zstd-19）及清单 `resources/office-engine/manifest.json`，并移除 `dsh/node_modules/@deepseek-ai/libreoffice-kit-win32-x64` 散装目录（`afterPack` 逐字节与摘要核对打包后的清单与归档），安装与升级阶段只写入 2 个文件、不落盘 `dsoffice.exe`；运行时由 `embedded-cli.mjs` 仅拦截该包 `package.json` 的解析，首次触发 Office 转换/预览时经跨进程文件锁、磁盘空间预检与 SHA-256 校验原子解压到非漫游目录 `%LOCALAPPDATA%\heluo-forge\office-engine\<engine>-<version>-<sha256[:12]>`，引擎未变时跨版本升级直接复用，真实卸载时由 `desktop-cli-unregister.mjs` 尽力清理缓存；再去除重复依赖：无根副本的嵌套包上提，与上层同版本的嵌套副本删除，一方包各自嵌着的同版本依赖，在它自己不声明任何依赖、且作用域内每个声明它的包都精确声明该版本时，合并为 `@deepseek-ai/node_modules/` 下的一份——合并的依据是清单：不声明任何依赖的包，按清单不从它所在的位置旁边解析任何东西，搬家不改变它加载什么；清单里没有、代码里却去加载的，这一步核对不到——并记入暂存记录；小原插件的 Pulsar SDK 不以散装依赖树随包：`scripts/prepare-pulsar-sdk.mjs` 安装锁定 `pulsar-client` 后，对 `src/pulsar-binding.js` 的 `binary.find()` 与 `src/Client.js` 的证书路径做 fail-closed 锚点检查并改写为固定位置，用仓库依赖 `esbuild` 按运行时依赖图（含 `protobufjs` 与 `long`）打成单个 `node_modules/pulsar-client/index.js`，保留原 `package.json`、目标架构原生库 `lib/binding/pulsar.node`、`src/cert.pem`、上游 `LICENSE`/`NOTICE` 与按实际打入包字节生成的 `THIRD-PARTY-NOTICES.txt`；`scripts/stage-desktop-payload.mjs` 校验该封闭布局（7 个文件、12 个条目，预算 16 条目与 24 MiB）、原生库目标架构与 SHA-256，在暂存记录 `pulsarSdk` 中写出文件数、条目数、字节数与预算，超限拒绝；`afterPack` 逐字节核对 SDK 的全部文件并按整包交付，不把其中的许可文本当作 Electron 自己的文件删除。`scripts/stage-primary-runtime.mjs` 随后按钉住的上游锁暂存内置运行时（pnpm 制品也由它按 `runtime-lock.json` 的同一行核验并随载荷解包），布局取自暂存好的 dsh 闭包，为本机构建时先运行再报告；Windows、macOS 与 Linux（x64/arm64）目标均把解释器带着而载荷用不到的目录与文件留在外面：Windows 裁剪 `tcl`、`include`、`libs`、`Lib/idlelib`、`Lib/lib2to3`、`Lib/turtledemo`、`Lib/tkinter` 与 `DLLs/` 里的 12 个文件（CPython 自带的 9 个测试扩展，以及 `_tkinter.pyd`、`tcl86t.dll`、`tk86t.dll`），macOS 与 Linux 裁剪 `include`、`lib/tcl9`、`lib/tcl9.0`、`lib/tk9.0`、`lib/itcl4.3.8`、`lib/thread3.0.6`、`lib/python3.12/{idlelib,lib2to3,turtledemo,tkinter}` 以及各目标对应的 `libtcl9.0.*`、`libtcl9tk9.0.*` 和 `_tkinter` 扩展（保留 `libpython3.12.*`、`libpython3.so`、Linux `share/terminfo` 与 `config-3.12-*`）；清单里的目录或文件缺失、或名不符实即拒绝暂存，此时一个都不删；`site-packages` 下的头文件、类型桩、导入库、Cython 声明与预编译字节码缓存（`__pycache__`）在全平台裁剪并同步更新对应 wheel 的 `RECORD`；`--stdlib-archive` 让载荷自己的解释器把标准库的纯 Python 打成一个归档——位置取自解释器自己的 `sys.path`（对 `/var -> /private/var` 等符号链接目录规范化后再相对 `dependencies/python` 解析），venv 与 ensurepip 之外的包整包进归档（包里的数据文件随模块，半个包找不到自带的 wheel），每个模块旁带按源码哈希校验的字节码（zipimport 只认源文件旁边的 `xxx.pyc`，也不往归档里写缓存；按时间戳校验的字节码换个时区就失效，每次导入都重新编译），字节码里嵌的文件名固定为模块在标准库里的路径——归档读回、逐项核对无误后才撤散装文件，两次打包字节一致，只在构建机自己的目标上执行，`release-bundle` 的原生构建任务（`build-desktop-macos-arm64`、`build-desktop-windows-x64` 与 `build-desktop-linux-x64-deb`）传入，交叉构建的 `build-desktop-linux-arm64-deb` 保持散装标准库；两份暂存都落在应用目录之内（`services/forge-desktop/.staged/`，git 忽略）——electron-builder 从应用目录起数它匹配的路径，只打包真实位于其内的文件。`scripts/build-desktop-installer.mjs` 从员工包的身份文件生成打包配置：规则在 `scripts/lib/desktop-payload.mjs`，一条规则两种投影（判定函数给核对与摘要，模式给 electron-builder），运行时闭包整棵进归档、规则命中的原生树整目录解包、其余随包；第三方包的开发用件（测试、文档、示例、变更记录、工程配置与 npm 的隐藏锁文件）不进归档，第三方包不论嵌在哪一层——顶层、一方包自己的 `node_modules` 下、或一方包共享后放在作用域的 `node_modules` 下——按同一规则，`@deepseek-ai` 一方包的文档与技能文本照常进归档。许可与声明文件不随包：`scripts/lib/licence-documents.mjs` 按文件名判定，只认文档——`packaging/licenses/__init__.py` 与 `notice.js` 这类代码不动——两个暂存器在暂存阶段删除 dsh 闭包与内置运行时里的许可文档，不分谁的包，wheel 的 RECORD 同步去掉对应的行；品牌、员工包与随包 Pulsar SDK 按清单原样交付，不在此列。electron-builder 的过滤模式不负责这件事：叫得出 `LICENSE` 的模式同样叫得出同名的目录，而它会把被排除的目录整棵剪掉，所以由打包后的核对把关；`scripts/lib/desktop-archive.mjs` 在 afterPack 把归档与暂存树逐文件核对（依赖清单允许缺少 electron-builder 明文移除的元数据字段，其余任何差异即失败），结果进入构建摘要；随后钩子扫一遍归档之外，暂存树里仍有许可文档即构建失败，Electron 自己的 `LICENSES.chromium.html` 与 `LICENSE.electron.txt` 删除并计数。安装包形态与升级语义（异版本先卸载再安装）由计划 §1 与 §4.3 规定。

Linux DEB 的 DSH 依赖按目标 CPU 和 glibc 安装，包括 npm 发布的可选原生包。暂存跳过依赖生命周期脚本，避免在交叉构建时生成构建机架构的二进制。若 DSH 清单声明了启动包，暂存按 Node.js 解析顺序检查启动链找到的原生包、预构建清单与目标 ELF 架构。缺失或不匹配时中止暂存。

Windows 安装器把应用包直接解到安装目录，每个文件只写一次，且不向 `$LOCALAPPDATA` 复制安装器自身（应用的更新器维护安装包缓存）。electron-builder 26 的默认流程先把应用包解到插件目录（`%TEMP%` 下）的一个子目录，再把每个文件从那里复制进安装目录，且默认调用的 `Nsis7z::Extract` 插件为单线程并丢弃返回值。`scripts/lib/desktop-nsis-direct-extract.mjs` 由构建脚本以 `--import` 预加载进 electron-builder 进程，包住组装 NSIS 脚本的方法并将 `installSection.nsh` 与 `include/installer.nsh` 换成副本：前者去掉向 `$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}` 复制 `$EXEPATH` 的宏调用，后者在 include 之后立即重定义解压宏，从 `7zip-bin` 解析出的 Windows 版 `7za.exe`（`HELUO_SEVENZIP_PATH`）释放到 `$PLUGINSDIR\heluo-7za.exe`，以 `nsExec::ExecToStack '"$PLUGINSDIR\heluo-7za.exe" x -y -bd -bb0 "-o$INSTDIR\." "${FILE}"'` 直接解压到安装目录，`7za.exe` 返回非 `"0"` 时先等待 1 秒自动重试至多 3 次（含首次共 4 次尝试）；仍失败时弹出 `MB_RETRYCANCEL` 并显示退出码与输出 `[$R0] $R1`，静默模式 `/SD IDCANCEL` 以退出码 2 退出，用户选择重试则等待 500 毫秒后回到解压循环，选择取消后以退出码 2 退出；成功后再检查退出码为 `"0"` 且应用可执行文件与 `resources\app.asar` 已在盘上，缺失时弹出本地化的失败提示并附上两个预期文件路径，以退出码 2 退出（`-bb0` 关闭逐文件输出，`\.` 防止尾部反斜杠转义引号；`$R0 != "0"` 按字符串比较，使进程启动失败返回的 `"error"` / `"timeout"` 同样被拒）。安装器保持 NSIS 默认的 CRC 校验，损坏的安装包进不了安装段；Windows 目标的压缩级别设为 `normal`（其余目标保持 `maximum`）以兼顾打包与解压速度。预加载模块以 `file:` URL 交给 `--import`：Windows 上的盘符路径会被当成 URL 协议。代价是不再有“先解到别处再复制”的保护：安装中断会在安装目录留下半成品，重跑安装器即可；上游的桌面安装器用暂存目录加整目录改名同时保住两者，本仓暂未引入那套机制。改写的安装段同时以 `kernel32::GetTickCount` 在安装器内部计时：总安装时间、进程检测（含是否弹提示与等待耗时）、旧卸载器执行、旧归档搬运与恢复、目录搬移、残留清扫、归档写出、`heluo-7za` 每次尝试与解压累计耗时、写卸载器、尝试次数和退出码（受控字符且限长）、文件安装阶段与文件安装后的收尾阶段；成功路径在段尾（注册表与快捷方式之后、`!macro doStartApp` 之前）写回执并随后调度旧树清理，解压取消与关键文件缺失路径在退出前写，均经临时文件改名写入 `$INSTDIR\resources\install-timing.json`；回执写失败被清除错误标志，不改变安装结果。应用读取回执后立即删除，下次启动不再重复记录。钉住的模板必须仍然带着这次改写所依赖的各行，每行恰好一次，否则构建失败而不是悄悄退回默认流程；预加载模块改写后写一份回执，构建脚本读不到回执就不报告安装包。Windows 包归档的 7-Zip 过滤器固定为 BCJ，即安装器自带解码器认得的那一个（自动选择可能挑到它解不了的，例如依赖携带的 ARM64 可执行文件）。其他目标的构建不受影响。

### 11.1 应用内升级交互

更新源来自校验通过的员工包配置。共用地址写在 `config.desktop.update.feedUrl`。选择[分网配置](../../../architecture/enterprise-config-end-to-end.md#42-填写规则)时，两个网络各有一个更新源，通道、公钥和 HTTP 开关共用。壳在工作台启动前复用安装器的记录读取函数，核对两个区域入口与当前包一致后，使用 `config.desktop.update.dev.feedUrl` 或 `config.desktop.update.office.feedUrl`。记录缺失、无效或不匹配时不请求更新，已生效的强制策略仍按下文执行。应用运行期间，手动检查、定时检查和下载都使用同一地址，访问失败不切网。

壳按平台和通道获取清单，校验安装包 SHA-512，并在配置公钥时校验清单的 Ed25519 签名。默认使用 HTTPS，显式登记的内网源可使用 HTTP。可信清单匹配时可以复用已下载文件；交接前重新校验。包缺失或变化时提供下载重试，先重新核对版本。

**块级差分**：Windows NSIS 更新带 `.blockmap` 时先做差分：与上一版相同的块从本机保留的上一版安装包复制，其余按区间向更新源取。两个待取区间之间不大于 16 KiB 的可复用段并入同一次请求，单次请求不超过 4 MiB；同时至多 4 个请求，单个区间失败后分别等待 500 毫秒与 1500 毫秒各重试一次，网络错误与 408、429、5xx 重试，其余 HTTP 错误不重试。需要取的字节超过整包的 85%、没有可复用的块、差分所需的上一版安装包或块映射缺失，或差分结果未通过 SHA-512 时，改取完整包。其他平台与安装形态直接取完整包。

**断点续传**：完整包写到安装包旁的 `<安装包名>.part`，旁边的 `<安装包名>.part.json` 记下版本、SHA-512、更新源给出的 `ETag`、是否声明 `Accept-Ranges: bytes` 与总体积。再次下载同一版本时从 `.part` 已有的长度续传：请求带 `Range` 与 `If-Range`，更新源答 `206` 且 `Content-Range` 的起点与已有长度一致才追加；答 `200`、`416` 或起点不符时丢掉 `.part` 从头取；更新源既未给出 `ETag` 也未声明支持字节范围时不请求续传。`.part` 属于别的版本或 SHA-512、不是普通文件或比清单的体积更长时同样丢弃。下载完成后核对长度与整包的 SHA-512，通过才改名顶替安装包；续传来的字节核对不符时丢掉 `.part` 再从头取一次。磁盘剩余空间小于安装包时不开始下载，写入中途空间用尽时清除 `.part`；清理更新缓存时一并清除其他包遗留的 `.part` 与 `.part.json`。

**进度与取消**：更新器至多每 200 毫秒报告一次进度（百分比、已收到的字节、总体积、按最近 5 秒收到的字节计的速率、是否差分），首尾各报一次。浮层与状态页在原位更新进度条和一行文字，不为进度重新加载页面；主进程只把数字经 `window.__heluoSetProgress` 交给页面，页面未加载完时等加载完成再告知。总长度未知时进度条为不确定态，只显示已收到的体积。Windows 任务栏同步显示进度，总长度未知时为滚动条；macOS 的 Dock 只显示百分比（它一旦进入不确定态就不再回到百分比），Linux 没有不确定态，总长度未知时不显示。普通更新在展开的浮层里提供「取消下载」，收起的条上显示百分比；取消后更新回到可再次下载的状态，已取到的 `.part` 留给下一次，差分已取到的部分不保留。退出应用同样结束进行中的下载。强制更新在状态页显示进度，不提供取消。

**更新摘要**：清单可带可选字段 `releaseNotes`（字符串或字符串列表，`latest*.yml` 与 `latest-linux.json` 通用）。壳把它整理为纯文本：去掉控制字符，整理空白后至多 6 行、合计 500 个字符，任一行形如标记（例如 `<b>`）时整份不采用。摘要只在浮层展开且更新尚未安装（可下载、已下载）时逐行列出，以纯文本渲染。`releaseNotes` 不参与清单签名；发布脚本当前不产出该字段，清单没有它时浮层不显示摘要。

普通更新在工作台页面成功加载且主窗口进入前台后，展开右上角的「小原 Work vX.Y.Z 已下载」，保留工作台焦点。可从右上角提示、托盘的「版本与更新」或窗口内快捷键打开浮层：macOS 使用 `⌥⌘U`，Windows 与 Linux 使用 `Ctrl+Alt+U`；浮层可用之前，后两个入口都不动作。「稍后提醒」将该来源、通道及目标版本的提示延后 24 小时，跨重启有效。目标版本变化、延后到期后回到前台时按就绪状态提示。浮层使用随包的 `brand/update.html`，主进程只处理本地页面主框架当前渲染版本的固定操作。

| 安装形态 | 交接 |
|---|---|
| Windows 员工包（NSIS） | 确认更新后禁止新发起的命令行修复。停机后等待正在执行的 CLI 登记和 PATH 任务释放锁，再由壳调用内置安装器保留受管回滚归档（历史非 v1 profile 无归档时记警告放行）；NSIS 确认唯一安装范围时退出并拉起安装器（`install-nsis`），无法确认范围时定位安装包（`reveal-nsis`）。进程存活不是工作台就绪的证据。 |
| macOS DMG、银河麒麟 deb | 先询问「退出并安装 / 继续工作」。安装包经系统安装器覆盖本副本的文件，运行中的工作台、profile 与命令行登记仍属于被替换的版本，打开安装包即意味着退出：同意后通过系统文件关联打开安装包并退出，工作台随之停止；选择「继续工作」时不打开，更新保持待安装。打开失败可重试或定位文件，同一次运行中对同一版本的重试不再询问。取消系统安装后重新打开应用，同一更新仍处于待安装。 |

回退到尚未管理随包小原AI助手的桌面版本时，先在当前客户端的 DSH「插件」页关闭小原AI助手，再退出客户端并回退。旧版安装器会拒绝选中与目标底座不匹配的扩展，错误码为 `EXTENSION_VERSION_MISMATCH`。

跨 DSH 0.4 存储迁移（`storages/workspace.json` 与 `schedule.json` 升至 `unit.version = 3`）的发行与回滚约束：`release-bundle` 发行渠道必须保留上一旧版正式安装包可供下载；`--prepare-desktop-rollback` 仅负责受管插件归档，不承担状态快照或旧版应用备份。新版首次通过 `runEmbeddedCli` 启动时自动在 `<DSH_HOME>/enterprise-archives/dsh-state/` 生成状态快照。需要回退时，须按固定顺序操作：① 完全退出 DSH 0.4 应用并确认 Host 已停止 → ② 使用当前随包安装器在 `--maintenance` 下执行 `--restore-dsh-state <快照目录> --profile heluo-desktop --json`（当前 v3 文件先移入 `restore-before-*`，再原子恢复 v2 状态；挪旁后任一步失败会回滚到恢复前活动状态并在 `restore-receipt.json` 记录 `rolledBack` / `rollbackFailures`）→ ③ 从发行渠道重新安装上一旧版应用并启动。在 DSH 0.4 中打开运行过的会话因包含 `environment/change` 事件，回退后旧版无法读取；未在 DSH 0.4 运行过的历史会话可正常读取。

主进程在用户数据目录 `updates/notice.json` 保存待确认目标、延后时间和已确认版本。安装交接后按已知进程状态显示「等待安装完成」或「更新安装未完成」。上次安装结果未知时保留等待状态，分别标明待确认版本和可定位的已校验包版本。已确认的安装失败仅影响同一目标的操作。运行版本与记录目标匹配、工作台就绪且提示实际展示后，记录一次「已更新」。普通安装交接失败后，在确认工作台已停止时恢复工作台。停止超时会结束本次安装请求，迟到的退出回执只触发工作台恢复。

强制策略由可信清单和用户数据目录 `updates/policy.json` 的原子持久化策略共同决定：只要当前版本仍不满足已生效的 `minSupportedVersion` 或强制目标版本（包括更新源暂不可达、更新配置或资产读取失败，或更新源回退版本但仍低于 `minSupportedVersion` 的情形），工作台即保持 `UPDATE_REQUIRED` 拦截，仅在版本已满足要求或收到可信解除清单时放行并清理持久化策略；若离线前本地更新缓存已存在并通过 SHA-512 校验对应目标包，可直接进入安装或打开交接，否则停在重试状态页。强制更新页仅接受当前渲染对应的操作，下载期间没有可接受的操作。正在使用工作台时从下载重试获知强制策略，当前操作可继续，更新提示取消延后入口，下次启动时应用强制门禁。

正式制品需核对 Windows x64 NSIS 安装包的下载、定位、管理员维护、旧归档保存与回退，macOS arm64 DMG 和银河麒麟 deb 的系统交接，以及重开版本、数据保留和强制更新断网恢复。目标内网更新源上另需核对差分取块的请求数与耗时、断点续传（更新源对安装包返回 `Accept-Ranges: bytes` 与 `ETag`）、下载中的进度与取消，以及 Windows 任务栏进度。两网各使用同一员工包完成安装，核对清单、签名与下载请求只到达本网络的更新源。企业源和目标终端安装结果以实机记录为准。
