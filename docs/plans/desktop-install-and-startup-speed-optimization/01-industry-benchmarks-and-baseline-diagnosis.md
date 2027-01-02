# 业界最佳实践调研与河洛全链路耗时基线诊断

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055A |
| 文档名称 | 业界最佳实践调研与河洛全链路耗时基线诊断 |
| 版本 | V1.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（对标业界成熟桌面应用实践，冻结小原 Work 三阶段源码级精确瓶颈基线） |

> 所属主计划：[小原 Work 桌面端首装、首启与日常启动提速实施方案](../2027-01-02-desktop-install-and-startup-speed-optimization-plan.md)（CORP-DSH-PLAN-055）。
> 编制依据：Electron 官方性能指南、Node.js 22/24 编译缓存规范、VS Code / Slack / Notion 桌面端启动工程实践、Windows NTFS 与安全过滤驱动实测规律、Linux `dpkg` 与 macOS `hdiutil` 压缩算法基准、[PLAN-055 的 EGM 评审与处置](../../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及仓库 `v0.3.2-alpha-9.7` 源码审计。
> 关联文档：[河洛桌面壳详细设计](../../design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[内置运行时实现与验证记录](../../design/verification/desktop-primary-runtime.md)、[首装与覆盖升级提速专项方案](02-first-install-io-and-packaging-plan.md)、[首启初始化提速专项方案](03-first-launch-bootstrap-and-profile-plan.md)、[日常启动与渲染提速专项方案](04-daily-startup-critical-path-and-renderer-plan.md)。

## 1. 业界桌面端安装与启动最佳实践调研

针对跨平台企业级 Electron + 本地 Node.js 服务架构（同类标杆包括 VS Code、Slack、Notion、Cursor 及 Codex 桌面端），业界在首装、首启与日常启动三个维度已形成可量化的工程共识：

### 1.1 安装包落盘与终端安全软件（EDR / Defender）协同最佳实践

| 实践领域 | 业界标杆做法与实测规律 | 小原 Work 现状对照 | 差距与演进方向 |
|---|---|---|---|
| **消灭散装小文件落盘（NTFS + 杀软过滤驱动定律）** | Windows NTFS 创建文件的元数据事务与内核安全微过滤驱动（如 `WdFilter.sys` / `MsMpEng.exe`、奇安信、亚信 EDR）按**文件句柄打开次数**逐个拦截扫描；落盘 3,000 个小文件的耗时通常是顺序写入等体积单文件的 **10–30 倍**（桌面端实测 2,200+ 冷脚本文件首次物化在过滤驱动与逐文件扫描下可恶化至数分钟）。标杆应用将全部静态脚本收进 `asar` 或高压缩单归档，冷门重型运行时延后至后台或按需物化。 | `dsh/` 闭包已进 `app.asar`，Windows `libreoffice-kit` 已压为单文件 `tar.zst`，`pulsar-sdk` 已收敛至 7 个文件；但 Windows `extraResources/primary-runtime` 仍散装落盘 **~2,800 个文件**（其中 Python 占 **2,433 个文件**，`resources/` 归档外文件合计 ~2,850 个，整包 `$INSTDIR` 约 **2,900 个文件**）。 | 将 Windows 启动主路径完全不使用的 `dependencies/python` 打包为 `python-runtime.tar.zst`，首装直接减少 **2,432 个小文件**落盘（见 `055B`）。 |
| **macOS DMG 磁盘镜像编码选型** | `electron-builder` 全局设置 `compression: 'maximum'` 会将 macOS DMG 默认从 `UDZO`（zlib）切换为 **`UDBZ`（bzip2）**；`bzip2` 为老旧单线程算法，在大体积 Chromium 二进制上仅比 zlib 缩减约 3% 体积，但挂载与拖拽拷贝解压速度下降数倍。Apple 原生硬件加速的 `ULFO`（LZFSE）在 Apple Silicon 上解压吞吐达 GB/s 级。 | `scripts/build-desktop-installer.mjs` 对非 Windows 目标统一配置了 `compression: 'maximum'` 且未显式指定 `dmg.format`，落入 `UDBZ` 慢速解码陷阱。 | 显式固定 `dmg.format: 'ULFO'`，消除 `bzip2` 拖拽安装瓶颈（见 `055B`）。 |
| **Linux DEB 归档压缩算法选型** | 400 MB 级软件包在 `zstd` 下的单核解压耗时约 `0.5s–1.2s`，`gz` 约 `1.8s–3.5s`，而 `xz -9` 高压缩下需 `7s–15s`（在国产飞腾/鲲鹏 ARM64 终端差距放大至 **5–10 倍**）。但需注意统信 UOS 20 旧版 `dpkg 1.19.7`（无 Ubuntu 补丁分支）不识别 `data.tar.zst`。 | Linux 目标受 `compression: 'maximum'` 驱动默认产出高压缩 `xz` DEB 包，麒麟 ARM 终端 `apt install` 解压偏慢。 | 默认固定 `deb.compression: 'gz'`（较 `xz` 快 3–4 倍且 100% 兼容麒麟 V10 与 UOS 20），并提供 `--deb-compression zstd` 供纯麒麟 V10 SP1+ 专包使用（见 `055B`）。 |
| **代码签名与企业 EDR 目录信任** | 未签名的 `.exe` / `.dll` / `.node` 二进制在首次落盘与首次 `CreateProcess` 时会触发 Defender SmartScreen 与企业 EDR 的深度启发式扫描甚至云端沙箱校验，造成首装与首启数秒至数十秒卡顿。 | 当前四端制品均未签名、未公证（`deploy/clients/README.md` 已注明）。 | 推进企业证书签名准入，并在运维手册提供企业终端安全软件标准化目录信任指引（见 `055B`）。 |

### 1.2 Node.js / Electron 进程冷启动与模块加载最佳实践

| 实践领域 | 业界标杆做法与实测规律 | 小原 Work 现状对照 | 差距与演进方向 |
|---|---|---|---|
| **主进程与引导层 Bundling（保真受控入口 + 消除模块树遍历）** | Electron 官方与 VS Code / Slack 均将「使用 `esbuild` / Rollup 打包主进程并按路由分块懒加载」列为第一铁律：未打包的数十个 ESM 文件在启动期会产生递归路径解析与逐文件读取，且必须保持确定性输出以稳定 V8 缓存键与打包校验门禁。 | 插件 UI 与 `pulsar-sdk` 已用 `esbuild` 打包，但 `services/forge-desktop/src/` 仍含 **57 个顶层文件**（56 个 `.mjs` + `foundation-web.patch.yml`，另含 `shell/` 等子目录共 70+ 模块）散装进 `app.asar`；日常启动还动态加载 **383 KB** 的全量安装器。 | 在原样保留 `FOUNDATION_SHELL_FILES` 三项受控字节恒等文件的前提下，将 `main.mjs`、`embedded-cli.mjs` 与约 25 KB 只读核验器预打包为紧凑入口（见 `055B`、`055D`）。 |
| **V8 持久化字节码缓存（`NODE_COMPILE_CACHE` + `enableCompileCache`）** | Node.js 22.8+ / 24 原生提供 `module.enableCompileCache(dir)` 与 `module.flushCompileCache()`，可将大型 JS 应用二次启动的解析编译耗时削减 **40%–70%**。关键实践：① 缓存落在本机非漫游盘（避开 VDI `%APPDATA%` SMB 共享）；② 短命引导进程与常驻子进程在关键节点显式 `flushCompileCache()`；③ Electron 主进程自身亦通过 JS API 开启。 | 已实现版本隔离的非漫游盘路径解析（`compile-cache.mjs`），但 ① **仅 `win32` 在工作台加载后主动 `flushCompileCache()`**，`darwin`/`linux` 未开主动刷盘；② 首启前置子进程退出前未主动刷盘；③ Electron 主进程自身未调用 `enableCompileCache`。 | 全平台开启主动刷盘、首启预检进程刷盘预热，并在 Electron 主进程首行启用 `module.enableCompileCache`（见 `055C`、`055D`）。 |
| **严禁启动关键路径上的双进程重复加载与在线改写运行期 `node_modules`** | 本地客户端托管后端服务时，预检逻辑应与服务宿主共享同一 V8 进程实例（先预检门禁、通过后原地监听端口）；同时严禁在 Windows 服务进程运行期间后台调用包管理器改写活跃 `node_modules`（易触发 NTFS 句柄锁 `EPERM`/`EBUSY`）。 | 全新首启阶段累计触发 **12 次子进程派生**（8 步顶层调用，含 DSH 内部二跳拉起 `pnpm`）；日常启动每次**串行拉起 2 次完整 DSH 子进程**（先 `--heluo-verify` 退出，再 `spawnProfile` 重头加载 DSH）。 | 全新首启采用构建期预烘焙离线种子 `profile-seed-<zone>.tar.zst`（Host 启动前原子展开，零运行期 `pnpm` 改写）；存量升级合批 `--heluo-init-preflight`；日常启动落地单进程 `--heluo-verified-serve`（见 `055C`、`055D`）。 |
| **网络请求移出阻塞关键路径（投机并行 + 切页前硬汇合）** | 桌面应用冷启严禁同步等待非本机网络 I/O；存在强制更新门禁时，应采用「本地持久化策略 0ms 拦截 + 远端请求与本机服务启动并行、主窗口加载工作台 URL 之前硬汇合」。 | 日常启动在拉起本机 DSH 前串行 `await checkBeforeWorkspace()`（超时上限 4,000 ms），弱网下直接拖慢启动 0.5–4 秒。 | 改为远端更新检查与本机 Host 启动全并行，在 `deferWorkspaceHandoff` 及工作台视图 `loadURL` 前硬汇合（见 `055D`）。 |

### 1.3 Chromium 渲染层交接与本地存储（SQLite）最佳实践

| 实践领域 | 业界标杆做法与实测规律 | 小原 Work 现状对照 | 差距与演进方向 |
|---|---|---|---|
| **双视图遮罩隐藏跨源导航与首屏加载（Zero-Flash Swap）** | 单一 `WebContentsView` 从 `file:` 本地状态页直接 `loadURL` 跳转到 `127.0.0.1` 回环服务时，Chromium 必须现场切换站点隔离渲染进程，且在旧页卸载与新页首帧绘制之间易出现白屏过渡并打断加载动画。成熟桌面壳采用独立 `statusView` 保持流畅动画，底层隐藏 `workspaceView` 完成跨源进程创建与首帧渲染后再原子显隐切换。 | 当前单 `context.ui.content` 先载入本地 `status.html`（小原星跃），等 `dsh web` 输出地址且通过更新门禁后再在原视图直接跳转 `127.0.0.1:30810`，切页瞬间卸载状态动画并暴露页面初始化间隙。 | 显式拆分 `statusView` 与 `workspaceView` 双槽位：在更新门禁放行后由隐藏态 `workspaceView` 后台完成导航与首屏渲染，HTTP 2xx + `did-finish-load` 后原子显隐瞬切（见 `055D`）。 |
| **SQLite 启动期懒打开、专用域隔离与 VDI 文件系统适配** | 桌面多数据库场景下：① 启动 `apply()` 严禁同步建表/迁移；② 业务本地库启用 `WAL + synchronous=NORMAL + busy_timeout=5000 + mmap_size=0`，但安全凭据库须严守专用端口与独立事务隔离；③ Windows VDI 网络挂载盘（UNC/SMB）上 `WAL` 易引发锁异常，须自动回退 `DELETE` 日志模式且不得静默搬迁用户既有库路径。 | `@heluo/forge-plugin-mail`（27 表 19 索引）等重度使用 `node:sqlite`；仓库已有 `CORP-DSH-ENG-004` 规范，但缺少对全仓插件 `apply()` 零同步 SQLite I/O 的静态棘轮守卫。 | 建立全仓插件 `apply()` 零同步 I/O 静态棘轮守卫，并在遵循 `CORP-DSH-ENG-004` 前提下标准化业务插件本地库惰性建连与 UNC/SMB 回退（见 `055D`、`055E`）。 |
| **性能预算棘轮门禁（Performance Ratchet Gate）** | Notion、Slack 与 VS Code 在 CI 中维护静态与运行期预算清单（文件数上限、启动静态模块数上限、启动子进程数上限），超标即阻断 PR。 | 仓库已为提示词 token 建立 `config/resident-context-budget.json` 棘轮门禁，但桌面包落盘文件数、启动子进程数与主进程模块数尚无独立性能棘轮。 | 新增 `config/desktop-perf-budget.json` 与静态检查器接入 `pnpm check`（见 `055E`）。 |

## 2. 小原 Work 现行全链路耗时基线诊断

基于 `v0.3.2-alpha-9.7` 代码实现，精确冻结首装、首启、日常启动三条关键路径的串行阻塞点与文件/进程开销台账。

### 2.1 首装落盘载荷台账（Windows x64 视角）

| 载荷分区 | 打包位置 | 当前归档外文件数 | 首装行为与主要成本 | 优化潜力判定 |
|---|---|---|---|---|
| Electron 运行时与框架资源 | `$INSTDIR` 根目录 | ~45 个（已裁非中英语言包与许可文档） | `heluo-7za` 直接顺序写出大二进制 | 已接近下限 |
| 桌面壳源码与内嵌 `dsh/` 闭包 | `resources/app.asar` | **1 个归档文件**（内含数万模块） | 单文件顺序写盘，免杀软逐脚本扫描 | `forge-desktop/src` 可保真 `esbuild` 预打包加速运行期加载 |
| 原生解包项（`.node`/`.dll`/`rg`/`pty`/CUA） | `resources/app.asar.unpacked` | ~20–40 个原生文件 | 操作系统动态加载必需 | 结构下限 |
| Office 转换引擎（`libreoffice-kit`） | `resources/office-engine/` | **2 个文件**（`tar.zst` + `manifest.json`） | Windows 首装不解压 `dsoffice.exe`，空闲/首次用时解压 | **成熟标杆范式，针对性升级后复刻至 Windows Python** |
| 小原 Pulsar SDK | `resources/pulsar-sdk/` | **7 个文件**（12 个目录条目） | 已由 ~800 文件 `esbuild` 收敛 | 已达结构下限 |
| 随包员工资产（`enterprise-assets/`） | `resources/enterprise-assets/` | ~15–25 个文件（`.tgz`、单平台 CLI、加密密钥） | 已裁外平台 CLI 二进制，均为紧凑文件 | 首装成本低，可再增 2 个 `profile-seed-<zone>.tar.zst` |
| **内置运行时（`primary-runtime/`）** | `resources/primary-runtime/` | **~2,800 个散装文件**（Windows Python 占 **2,433 个** / `115,150,411` B + `node.exe` + `pnpm` 散装树） | **当前首装最大小文件风暴源**：`tzdata`、`pip` 与 13 个 wheel 逐个写盘并触发 Defender `WdFilter` 逐句柄扫描 | **头号首装优化靶点（单此一项削减 2,432 个散装落盘文件，使 `resources/` 降至 ≤ 450、整包 `$INSTDIR` 降至 ≤ 550）** |

### 2.2 首启串行子进程与磁盘多写台账（共 8 组调用、累计 12 次子进程派生）

在全新终端首次打开小原 Work 时，从 `shell.mjs` 进入 `performFirstRun()` 再到 `startWorkspace()`，主路径发生以下串行动作：

1. **资产全量流式哈希（`assetsVerifyMs`）**：读取 `resources/enterprise-assets/` 下全部 `.tgz` 与二进制计算 SHA-256。
2. **解析 383 KB 安装器模块**：`import(assets.installerPath)`。
3. **网络区域与 IAM Discovery 并行预取**：已实现 400ms 消歧短路与后台并行请求。
4. **子进程 #1（`verifyFoundationHost`）**：拉起 `ELECTRON_RUN_AS_NODE` 执行 `dsh --version`。
5. **子进程 #2（`createProfile`）**：拉起 `ELECTRON_RUN_AS_NODE` 执行 `dsh --profile heluo-desktop --from-default-profile web --dump-config`。
6. **子进程 #3 & #4（`verifyFoundationPnpm`）**：拉起 DSH 执行 `dsh plugin --profile heluo-desktop --version`，DSH 内部二跳拉起 `node pnpm.mjs --version`。
7. **归档二次写盘（`stageDesktopArchive`）**：将底座、研发套件、小原及全部扩展 `.tgz` **整包复制写入** `$DSH_HOME/enterprise-archives/<digest>/`。
8. **子进程 #5 & #6（`installFoundation` 主安装）**：拉起 DSH → 二跳拉起 `pnpm add --offline`，将全部扩展解压写入 pnpm store 并链接至 `profile/node_modules`。
9. **子进程 #7 & #8（`pinSuiteMembers`，含研发套件时）**：改写 `optionalDependencies` 后**再次拉起 DSH → 二跳拉起 `pnpm install --offline`**。
10. **同步全目录树哈希（`installedTreeSha256`）**：遍历计算 `@heluo/forge-enterprise-bundle` 已安装目录 SHA-256 写入 `.heluo-enterprise-install.json` 回执。
11. **子进程 #9（合并门禁核验 `verifyInstall`）**：拉起 DSH 执行 `--patch foundation-web.patch.yml --dump-config`。
12. **子进程 #10 & #11（凭据分两次进程入库）**：先拉起 `heluo-forge.mjs client-secret set` 写 IAM 密钥，再拉起 `heluo-forge.mjs --deliver-secrets` 写普通业务密钥。
13. **CLI 绑定发布（`reconcileDeferredCli`）**：同步等待 `await cli.ready`。
14. **子进程 #12（`startWorkspace`）**：拉起正式 DSH Web Host 子进程（前序子进程退出前未主动 `flushCompileCache`，Web Host 仍承受冷编译开销）。

### 2.3 日常启动关键路径串行阻塞台账

结合 `services/forge-desktop/src/shell.mjs`（第 380–408 行）与 `workspace-controller.mjs`（第 253–345 行），日常冷启动的实际关键路径为：

```text
[Electron 启动]
  ├─ openWindow() + 渲染本地 status.html (windowReadyMs: 快，已异步化)
  ├─ ensureEnv() 读取 24h shell-env-cache.bin (envMs: < 5ms)
  │
  ▼ [串行锁 #1: shell.mjs:399 await cli.ready]
  ├─ beginCliStartup()
  │    ├─ verifiedAssets.verify()  <-- 每次日常启动对全部多 MB .tgz 流式重算 SHA-256！
  │    ├─ import(init-enterprise-plugin.mjs)  <-- 解析 383 KB 全量安装器脚本！
  │    └─ prepareStartupCli() 只读比对登记
  │
  ▼ [进入 startWorkspace()]
  ├─ 后台启动 startWorkspaceVerification()
  │    ├─ workspaceTreeSha256 (batchSize=8 逐批读盘哈希 -> treeHashMs)
  │    └─ spawn 子进程 #1 (--heluo-verify 加载整棵 DSH 跑 --version + --dump-config)
  │
  ▼ [串行锁 #2: workspace-controller.mjs:266 await checkBeforeWorkspace()]
  ├─ 等待内网更新源 HTTP 响应（正常 50-300ms，弱网/VPN 抖动最长硬卡 4,000ms！）
  ├─ reclaimLeaseOrphan() 检查旧 PID 租约 (< 1ms)
  ├─ discardRestoredDeliverySecret() 检查覆盖升级残余密文 (常态 absent < 0.2ms)
  │
  ▼ [串行锁 #3: runtime.mjs beforeStart -> await check.promise]
  ├─ 必须等子进程 #1 (--heluo-verify) 完全退出 (verifyWaitMs)
  │
  ▼ [串行重跑一遍 DSH: spawnProfile() + writeRuntimeLease()]
  ├─ spawn 子进程 #2 (正式 Web Host，从零再加载一遍 DSH + 全部启用插件 apply -> hostReadyMs)
  │
  ▼ [单视图跨源导航切换渲染进程: loadWorkspacePage()]
  └─ 单一 WebContentsView 从 file: 跳转至 127.0.0.1:30810（卸载状态页 + 切换渲染进程 + 加载前端 bundle -> loadMs）
```

**诊断定论**：日常启动的核心浪费在于 **「两遍 DSH 子进程串行冷启动」+「三道前置串行等待锁（`cli.ready`、远端 `checkBeforeWorkspace`、`verify` 退出后才 `spawn`）」+「日常只读路径上对几十 MB 未消费 `.tgz` 的重复哈希与 383 KB 安装器加载」+「单视图直接跨源跳转暴露渲染进程切换与首屏空白期」**。针对上述根因的逐项工程解见 `055B`、`055C`、`055D` 与 `055E`。
