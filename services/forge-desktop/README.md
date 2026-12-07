# 小原办公桌面壳

状态：可用（开发骨架）。判断逻辑与装配层离线测试齐备（截至 2026-12-04 核对：壳 272 例离线用例、macOS 15.7.3 `arm64` 实机探针 25/25 通过）；已接入 `release-bundle` 构建 macOS `arm64` DMG 与 Windows `x64` NSIS 安装包供内部验证，Windows / Linux 真机及真实企业 IAM 联调仍待验收（见[未验证项](#未验证项)）。

本目录为自有的 Electron 应用工程：主窗口加载本机 `dsh --profile heluo-desktop`（macOS 与 Windows 采用无边框窗口，系统控制按钮叠在内容上；Linux 沿用系统框架），配合托盘常驻。壳不修改 DSH 本体，也不编译上游 `apps/desktop`。

- **详细设计**：[桌面壳详细设计](../../docs/design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）
- **实施与打包计划**：[桌面端成套打包工作计划](../../docs/plans/2026-11-19-desktop-bundle-packaging.md)（CORP-DSH-PLAN-026）

---

## 清单

### 版本锁定与依赖来源
- **构建工具链**：`package.json` 的 `devDependencies` 精确锁定 `electron@44.7.0`（dsh 原生加载器校验 Electron 指纹白名单，禁止浮动版本）与 `electron-builder@26.0.12`。两者仅用于构建安装包，npm 清单（`files: ["src","README.md"]`）不夹带工具链；`onlyBuiltDependencies` 仅放行 `electron` 二进制下载，`@electron/node-gyp` 锁定 npm 发布版。
- **镜像配置**：Electron 与 builder 依赖可通过环境变量 `ELECTRON_MIRROR`、`ELECTRON_BUILDER_BINARIES_MIRROR` 指定镜像（不入库）。
- **运行时锁定**：
  - `runtime-lock.json` 锁定 `@deepseek-ai/dsh` 制品与载荷内 `pnpm` 版本（须与根 `packageManager` 一致，由 `stage-primary-runtime.mjs` 随内置运行时解包）。
  - `primary-runtime-lock.json` 逐字节锁定上游同版内置运行时（Node.js、CPython 与各 wheel，Node.js 与根 `.node-version` 同版）。
  - 清单中的 `engines.dsh` 须与内嵌运行时锁定版一致（仓库检查器要求；壳本身非 DSH 插件，离线单测不依赖安装 `electron`）。

### 载荷暂存、裁剪与许可过滤
- **构建入口与规则**：由 `scripts/build-desktop-installer.mjs` 读取 `scripts/lib/desktop-payload.mjs` 规则并交给 `electron-builder`。
- **源码与开发文件排除**：归档排除 TypeScript 源码/类型声明、source map、调试符号与 `.package-lock.json`；第三方包排除 `test`/`tests`/`__tests__`/`docs`/`example`/`examples`、`CHANGELOG*`/`HISTORY*` 与非许可类 `.md`/`.markdown`（`@deepseek-ai/*` 作用域下文档保留）；嵌套重复依赖按作用域合并或上提至 `@deepseek-ai/node_modules/`，支持 `--max-dsh-bytes` / `--max-dsh-files` 预算门禁。
- **许可与声明文件剔除**：由 `scripts/lib/licence-documents.mjs` 按文件名精准识别并由两个暂存器在暂存阶段删除（`LICENSE`、`LICENSE.md`、`NOTICE`、`CopyrightNotice.txt`、`license-cc0`、`LICENSE.APACHE` 及 `licenses/` 下文档，同步更新 wheel `RECORD`；保留 `packaging/licenses/__init__.py`、`notice.js` 等代码文件及品牌/员工包）。`scripts/lib/desktop-after-pack.mjs` 在 `afterPack` 阶段删除 Electron 自带的 `LICENSES.chromium.html` 与 `LICENSE.electron.txt`，并校验暂存树无残留许可文件。
- **Office 引擎与平台裁剪**（`scripts/stage-desktop-payload.mjs`）：
  - 按目标平台裁剪第三方 `prebuilds/`，仅保留对应平台的原生或 WASM Office 引擎。
  - 原生引擎剔除 `sources/`，Windows 布局额外剔除 `program/share` 下 9 个仅用于图形界面的目录（保留 Calc `numbertext`、Word 兼容指纹、字体、DTD 等转换必需目录），并在 `resources/THIRD-PARTY-SOURCES.txt` 记录引擎源码包位置。

### 内置运行时与平台产物格式
- **内置运行时（`scripts/stage-primary-runtime.mjs`）**：按 `primary-runtime-lock.json` 暂存 Node.js、pnpm、CPython 与 Office 库；打包时整棵收进 `app.asar`（原生库与可执行文件解包至 `app.asar.unpacked`），`afterPack` 逐文件校验。Windows 目标额外剔除 `DLLs/` 下 12 个无用文件（9 个测试扩展与 `_tkinter.pyd`、`tcl86t.dll`、`tk86t.dll`），并以 `--stdlib-archive` 将纯 Python 标准库与源码哈希校验的 `.pyc` 打成可复现归档。
- **macOS**：`--target mac` 输出压缩 `dmg`（`writeUpdateInfo: false`），`afterPack` 清理 `Electron Framework.framework` 中除 `Base.lproj`、`en.lproj`、`zh_CN.lproj`、`zh_TW.lproj` 外的语言包。
- **Windows**：NSIS 采用 `compression: 'normal'`、7-Zip BCJ 过滤、关闭差分包并保留卸载时用户数据（`deleteAppDataOnUninstall: false`）；通过 `scripts/lib/desktop-nsis-direct-extract.mjs` 预加载替换脚本，使用随包 `7za.exe` 直接解压至 `$INSTDIR`。另支持 `--target win-dir` 与 `scripts/lib/desktop-directory-zip.mjs` 生成绿色免安装 zip（打包后逐文件与 7-Zip 解码校验）。
- **Linux**：支持 `--arch` 指定 `x64` / `arm64`，按 `electronLanguages` 保留语言包。

---

## 模块

| 文件 | 职责 |
|---|---|
| `src/runtime.mjs` | dsh 子进程生命周期状态机：`idle → starting → ready → stopping → stopped`（失败态 `failed`）；进程结束或超时后等待至多 1 秒读完管道残余输出并保留两路尾部 |
| `src/launch-url.mjs` | 解析 `dsh web: <地址>` 提取 launch URL 与端口占用；`repeatable` 抹去查询串、片段与 `token=` 值 |
| `src/loopback.mjs` | 回环地址唯一判定：仅允许 `http://127.0.0.1:<端口>` |
| `src/navigation.mjs` | 窗口导航处置与权限请求判定（默认一律拒绝） |
| `src/shell-env.mjs` | 解析登录 shell 环境并与 GUI 环境合并，剥离干扰内嵌运行时的 Node/Electron 变量 |
| `src/process.mjs` | 一次性子命令执行与超时控制；向安装器提供 dsh 与插件脚本执行器 |
| `src/embedded-cli.mjs` | dsh 唯一调用入口：以载荷 Node + pnpm 作为包管理器运行 `runCli({ packageManager })` |
| `src/primary-runtime.mjs` | 校验随包内置运行时并导出 `DSH_PRIMARY_RUNTIME` |
| `src/pnpm-store.mjs` | 在 profile 目录探测载荷 pnpm 解析出的 store 路径供首启预检，失败静默回落 |
| `src/diagnostic.mjs` | 提取安装器结论、组装失败日志（退出码/信号、两路输出尾部、IAM 连通性诊断）与状态页参数 |
| `src/iam-probe.mjs` | 基于安装器报告的 Discovery 地址依次检测域名解析、端口连通与 IAM 响应 |
| `src/first-run.mjs` | 发现并校验企业资产、管理首启标记、委托安装器初始化 profile |
| `src/lifecycle.mjs` | 关窗隐藏、托盘菜单与退出判定 |
| `src/log.mjs` | 按天轮转事件日志（`logs/shell-YYYY-MM-DD.log`，保留 7 天，脱敏敏感字段与 URL 参数）及未捕获异常处理 |
| `src/window-chrome.mjs` | 无边框平台判定、注入顶部拖拽区与原生按钮避让样式（macOS 侧栏上内边距 38px，Windows 顶栏左/右留空下限 144px） |
| `src/shell.mjs` | 装配各模块至注入的 Electron 接口（解耦以支持离线替身单测） |
| `src/main.mjs` | 程序入口，绑定真实 `electron` 与安装后路径 |

模块间不互相持有状态，跨模块仅通过参数与回调传递；除 `main.mjs` 外均不直接 `import 'electron'`。

---

## 历史安装的覆盖升级

早期桌面 `heluo-desktop` profile（含 `v0.1.34`）可能将插件 `file:` 依赖指向旧 App 内部员工包。覆盖升级前，管理员须先完全退出旧 App 及 Host，使用该 profile 实际的 `DSH_HOME`，在旧 App 仍在原位时运行新版准备命令：

- **源码工作区**：
  ```sh
  node scripts/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```
- **macOS（已挂载新版 DMG）**：将 `FORGE_CANDIDATE_APP` 设为挂载卷内新版 App 的绝对路径：
  ```sh
  ELECTRON_RUN_AS_NODE=1 "$FORGE_CANDIDATE_APP/Contents/MacOS/heluo-forge-enterprise" \
    "$FORGE_CANDIDATE_APP/Contents/Resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
    --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```
- **Windows（解压新版 `win-x64.zip` 至 `$ForgeCandidate`，保留旧应用原位）**：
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
- **Linux（`dpkg-deb -x` 解压新版 deb，设 `FORGE_CANDIDATE_BIN` 为二进制绝对路径）**：
  ```sh
  ELECTRON_RUN_AS_NODE=1 "$FORGE_CANDIDATE_BIN" \
    "$(dirname "$FORGE_CANDIDATE_BIN")/resources/enterprise-assets/installer/init-enterprise-plugin.mjs" \
    --prepare-desktop-rollback --profile heluo-desktop --maintenance --json
  ```

命令输出 `desktop-rollback-prepared` 即通过（归档保存至 `$DSH_HOME/enterprise-archives/desktop-rollback/`），随后可覆盖安装新版。若包替换失败可通过宿主恢复旧包并核对归档、配置与回执（Windows 旧 profile 另核对 `.heluo-archives`）；遇 `ROLLBACK_UNAVAILABLE` 按[安装与回退要求](../../docs/architecture/public-enterprise-bundle.md#43-安装首启与更新)保留现场并恢复受信旧交付。

---

## 边界

### 进程、端口与 Profile 隔离
- **固定端口与回环限制**：web 服务仅绑定 `127.0.0.1:30810`（与终端 `dsh web` 默认 3080 端口隔离，可并行运行），非回环地址拒绝加载；端口固定使窗口 `localStorage` 状态跨启动保留。
- **Profile 与凭据边界**：壳独占 `heluo-desktop` profile，不读写终端 `web` 或官方 `desktop`；与终端共享 `$DSH_HOME` 顶层会话及官方凭据，但模型与补丁层配置各自独立写入 `cordis.patch.yml`（合规要求严格隔离时壳可指定独立 `DSH_HOME`）。企业凭据库按系统用户目录存放（macOS `~/Library/Application Support/HeluoForge`、Windows `%LOCALAPPDATA%\HeluoForge`、Linux `$XDG_DATA_HOME/HeluoForge`）。
- **状态与生命周期**：launch URL 仅取自完整输出行且含进程令牌，不进日志与快照；非本机服务的 `http(s)` 导航交由系统浏览器打开（服务端重定向直接拦截）；不确定状态保持原状，不重复启动或返回旧地址。

### 员工包、包操作与内置运行时
- **员工包准入**：候选目录首个含清单的包即为当前员工包，任一清单路径为符号链接或缺失（除安装器删除的密钥文件外）即启动失败；校验摘要仅防损坏，来源可信由分发渠道与安装位置守护（见设计 §6）。
- **包操作与 store 自愈**：每次包操作均通过载荷 Node 运行载荷 `bin/pnpm.mjs`（不依赖 PATH）。壳先读取安装器 `CAPABILITIES` 清单：`--pnpm-from-host` 与持久归档能力为必需前提（缺失报 `INSTALLER_CAPABILITY_MISSING`）；遇到 store 不一致时，优先通过 `--pnpm-store` 预检并在获权时（`--reinstall-on-store-mismatch`）逐项清空 `profiles/heluo-desktop/node_modules` 后重装（「先删后装」），未获权则报 `PROFILE_STORE_MISMATCH` 提前中止。
- **密钥预置与清理**：安装器通过 `embeddedScriptExec` 以应用二进制直接运行插件自带 `@heluo/forge-iam/bin/heluo-forge.mjs` 写入凭据，完成后仅清理摘要一致的交付明文（自定义凭据库或证据不足时保留并记入首启日志）。
- **内置运行时交接**：壳仅设置 `DSH_PRIMARY_RUNTIME`（覆盖用户 shell 同名变量），载荷缺失或非本机构建报 `EMBEDDED_RUNTIME_MISSING`。Windows 原地使用载荷不复制；macOS / Linux 首次由底座补丁层复制至 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime` 复用。
- **子进程环境**：继承用户登录 shell 环境并剥离干扰内嵌运行时的 Node/Electron 变量，保留企业终端管控常用的库注入变量。

### 窗口安全、引导与事件日志
- **视图隔离**：引导页、工作区、更新浮层与企业认证视图均强制 `contextIsolation`、`sandbox`，禁用 `nodeIntegration` 与 `preload`，默认拒绝所有权限请求。
- **首启窗口与排障**：需首启或首启失败时先开窗口加载本地 `brand/status.html`（无外链、不承载配置值），可通过托盘「重试企业配置」幂等续跑；运行时失败仍弹框退出。`logs/first-run.log`（0600）记录完整安装结论、退出码/信号及本机服务两路输出尾部（每路至多 60 行 / 8 KiB，单行限 600 字；正式分发前需确认是否收敛错误原文中的本机路径与 Discovery 地址）。
- **无边框外观与事件日志**：macOS / Windows 隐藏系统标题栏并移除应用菜单，关窗仅隐藏窗口，托盘「退出」先停服务再直接退出。`logs/shell-YYYY-MM-DD.log`（0600，保留 7 天）记录阶段事件、只保留 URL origin 并脱敏 `token=` 与密钥类字段，支持 `HELUO_DESKTOP_LOG_LEVEL`（`debug`/`info`/`warn`/`error`）及托盘「打开日志文件夹」。

---

## 未验证项

`release-bundle` 已随 tag 构建 macOS `arm64` 与 Windows `x64` 安装包供内部构建验证；在以下项全部收口前，产物不进入正式对外分发：

1. **跨平台安装、内置运行时与自承载启动**
   - Windows `x64`（此前 `v0.1.17` 仅完成安装器入库，web profile 曾报 `START_TIMEOUT`，根因待下一版包取证）与 Linux 真实自承载启动、Windows VM 端到端安装、NSIS 静默升级与数据保留、麒麟双架构打包与托盘表现。
   - Electron 44.7.0 内嵌 `node:sqlite` 在 Windows 与 Linux 上的可用性；载荷 Node/pnpm 跨平台启动与 `pnpm store path` 预检落点；`heluo-desktop` 独占 profile 与固定端口 `30810` 的真机跨启动验证（现冒烟均取自 `--profile web`）。
   - Windows `python312.zip` 标准库归档的 `sys.path` 首位加载与 venv 兼容性、Windows 原地载荷被占用时的升级行为、Linux/Windows 内置运行时构建与签名构建下 Mach-O 处理。
2. **无边框窗口与多端交互**
   - Windows 无边框窗口的按钮避让、拖动、贴靠、最大化边距、Alt+Space 菜单及 Win10/Win11 差异；macOS 仅在合成页面完成探针校验，真实工作台页面避让、鼠标拖动与浅色外观仍待核验；事件日志与首启故障日志在 Windows / Linux 的落盘。
3. **企业环境、品牌与许可**
   - 真实企业 IAM 与网关联调、含品牌配置的真实员工包（本机调试默认写用户目录凭据库，沙箱测试须显式指定 `HOME` 或 `HELUO_FORGE_STORE_DIRECTORY`）。
   - Office 引擎裁剪 9 个图形目录后对 `docx`/`xlsx`/`pptx` 转换结果的逐项比对；第三方再分发许可不随包方案的最终书面法务结论。
4. **并发与异常容错**
   - 壳与终端 `dsh web` 同时打开同一会话的行为；真实 pnpm 下 store 不一致反应式自愈与目录联接清理；异常退出遗留进程占用 `30810` 端口时的 `PORT_CONFLICT` 提示；失败页「一键诊断」（`#heluo-diagnose`）在 Electron 实机与真实 IAM 不可达场景下的取证。

---

## 检查

```sh
node scripts/link-workspace.mjs
node --test services/forge-desktop/test/*.test.mjs
```

- **内置运行时与打包契约**：仓库根运行 `tests/stage-primary-runtime.test.mjs`、`tests/zip-archive.test.mjs`、`tests/desktop-shell-contract.test.mjs`；agent 运行层探测见 `node scripts/probe/run-primary-runtime-probe.mjs --resources <暂存目录>`（[探针说明](../../scripts/probe/README.md)）。
- **无边框与事件日志实机探针**：`services/forge-desktop/node_modules/.bin/electron scripts/probe/run-desktop-shell-chrome-probe.mjs`（无需员工包与 dsh）。
