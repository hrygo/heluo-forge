# 日常启动关键路径与渲染首帧提速专项方案：核验启动合一、并发门禁与显式双视图

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055D |
| 文档名称 | 日常启动关键路径与渲染首帧提速专项方案：核验启动合一、并发门禁与显式双视图 |
| 版本 | V1.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（日常启动子进程数严格收敛至 1 个，Foundation v1、租约锁、删密门禁、强制更新与 CORP-DSH-ENG-004 100% 等价，bootMs 下降 ≥ 45%） |

> 所属主计划：[小原 Work 桌面端首装、首启与日常启动提速实施方案](../2027-01-02-desktop-install-and-startup-speed-optimization-plan.md)（CORP-DSH-PLAN-055）。
> 编制依据：[桌面壳模块边界、接口与窗口配置](../../design/services/desktop-shell/01-architecture-and-modules.md)（CORP-DSH-DESIGN-025A）、[桌面壳启动流程与失败模式](../../design/services/desktop-shell/03-lifecycle-and-failure-modes.md)（CORP-DSH-DESIGN-025C）、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（CORP-DSH-ENG-004）、[业界最佳实践与基线诊断](01-industry-benchmarks-and-baseline-diagnosis.md)（CORP-DSH-PLAN-055A）、[PLAN-055 的 EGM 评审与处置](../../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及 `services/forge-desktop/src/` 核心控制器源码。
> 关联文档：[河洛桌面壳详细设计](../../design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[首启初始化提速专项方案](03-first-launch-bootstrap-and-profile-plan.md)、[可观测性与验收规范](05-observability-ratchet-gates-and-acceptance.md)。

## 1. 日常启动关键路径重构总览

针对 `055A §2.3` 诊断出的日常冷启动五大耗时源，结合 EGM 评审对 `runtime-pid.json` 租约顺序、`discardRestoredDeliverySecret` 放行前收口以及「强制更新未放行前严禁 `workspaceView` 发起 `loadURL`」三项安全不变量的加固，本专项通过 **6 项协同改造（`D-01`–`D-06`）** 将串行多进程启动链重构为安全严谨的并发流水线：

```mermaid
sequenceDiagram
  autonumber
  participant M as Electron 主进程 (enableCompileCache)
  participant G as 并行门禁池 (TreeHash / CLI / Secret / Updater)
  participant H as 单一 DSH 子进程 (--heluo-verified-serve)
  participant S as 状态视图槽位 (statusView)
  participant W as 工作台视图槽位 (workspaceView, 初始隐藏)

  M->>S: openWindow() 立即挂载 statusView 呈现 status.html (小原星跃)
  M->>M: ensureEnv() (< 5 ms) + 同步校验本地 updates/policy.json (已知强更 0 ms 阻断)
  M->>M: await reclaimLeaseOrphan() (< 1 ms 前置完成，杜绝与新 writeRuntimeLease 竞态)
  par 四路并发执行（零网络前置阻塞、零双倍 DSH 加载）
    M->>H: spawn 单一受控子进程 (--heluo-verified-serve) 并写入新 runtime-pid.json
    H->>H: 读取内嵌 DSH 版本 + 内存跑 1 次 runCli(--dump-config)
    H-->>M: IPC(heluo-verified-serve/1) 上报 preflight-dump
  and
    M->>G: 加载 foundation-verifier-lite.mjs (25 KB) → workspaceTreeSha256(batchSize=32)
  and
    M->>G: beginCliStartup() (verifyControlPlane < 15 ms) + discardRestoredDeliverySecret() (absent < 0.2 ms)
  and
    M->>G: pendingUpdateCheck 异步请求远端更新源 + 预实例化隐藏 workspaceView 对象与权限闭包
  end
  M->>M: 汇合门禁 1：assertHostVersion + verifyFoundationDump + treeHash + cliReady + secretClean 全通过
  M->>H: IPC 发送 proceed-serve 放行（任一失败则发 abort-serve 停机，30810 零监听）
  H->>H: 热 V8 实例原地调用 runCli(--host 127.0.0.1 --port 30810) (插件 apply 懒打开 SQLite)
  H-->>M: stdout 输出 dsh web 回环就绪地址 launch.href
  M->>G: 汇合门禁 2（在 deferWorkspaceHandoff 与 loadURL 之前）：await pendingUpdateCheck
  alt 远端返回 force: true 强制更新
    M->>H: stopRuntimeBounded() 立即停机清租约（中止等待小游戏，workspaceView 零次 loadURL）
    M->>S: statusView 切入强制更新下载页
  else 无新增强制更新（普通 available 透传至 afterLoad 静默预下载）
    M->>W: 隐藏态 workspaceView.webContents.loadURL(launch.href)（statusView 保持流畅动画遮罩）
    W-->>M: HTTP 2xx + did-finish-load 首帧就绪 → 原子显隐切换呈现 workspaceView（或小游戏传送门 0ms 瞬切）
    M->>M: 启动首帧后后台任务串行协调器 (0s CLI -> +1.5s 插件预热 -> +3s 双端刷编译缓存 -> +4s Win Python 物化)
  end
```

## 2. `D-01`：单进程「核验即启动」（`--heluo-verified-serve`）

### 2.1 为什么能直接砍半 Host 启动耗时

现行实现每次日常启动串行拉起两个 `ELECTRON_RUN_AS_NODE` 进程：进程 #1 跑 `--heluo-verify`（加载 V8、路径钩子、`@deepseek-ai/dsh` 及 Cordis 配置树，导出 `--dump-config` 后立即退出），进程 #2 跑 `spawnProfile`（把完全相同的模块与配置从头再加载一遍后监听端口）。合入同一进程后，**100% 消除第二次 OS 进程创建（Windows `CreateProcess` + Defender 进程扫描）、第二次 ESM 模块图链接及第二次配置加载**。

### 2.2 状态机、前置锁顺序与可重入安全契约（`heluo-verified-serve/1`）

针对 EGM 评审指出的 `runtime-pid.json` 租约竞态、`discardRestoredDeliverySecret` 覆盖升级删密门禁及上游 `entry.runCli` 可重入风险，制定以下严格契约：

1. **前置顺序铁律（消除 PID 租约竞态）**：
   - `workspace-controller.mjs` 的 `spawn` 回调会立即调用 `writeRuntimeLease(handle)` 写入新子进程 `runtime-pid.json`。因此 **`await reclaimLeaseOrphan()` 必须在调用 `runtime.start()` 之前同步完成**（常态无孤儿时仅读取一次本地小 JSON 或判空，耗时 `< 1 ms`；确有残留旧进程时也必须先将其终止回收再启动新进程，绝不允许与 `spawn` 并发）。
2. **子进程侧（`embedded-cli.mjs`）——将 `runCli` 调用收敛为 2 次**：
   - 仅当 `process.argv[2] === '--heluo-verified-serve'`、`process.connected === true` 且参数严格匹配 `--profile heluo-desktop --patch <absPath> --host 127.0.0.1 --port 30810 --no-open` 时进入该模式（否则直接 `BAD_ARGUMENT` 退出）。
   - **Phase 1（内存只读预检，零额外 `--version` `runCli` 调用）**：
     - **直接读取内嵌宿主版本**：直接从受管只读路径 `dsh/node_modules/@deepseek-ai/dsh/package.json` 读取 `version`（单测锁定与 `dsh --version` 输出逐字一致），省去第一次 `entry.runCli(['--version'])` 调用，降低上游 CLI 状态污染面；
     - **隔离捕获 `--dump-config`**：临时接管 `process.stdout.write` 至内存缓冲区（防止 YAML 落入主进程 `findLaunchUrl` 的 stdout 扫描器），设置 `process.argv = [exec, entryPath, '--profile', 'heluo-desktop', '--patch', patchPath, '--dump-config']` 调用 **第 1 次** `await entry.runCli(options)`，随即恢复原始 `process.stdout.write` 并核验 `process.exitCode` 为空或 `0`。
   - **Phase 2（挂起等待主进程门禁裁决）**：
     - 通过 IPC 发送 `{ channel: 'heluo-verified-serve/1', type: 'preflight-dump', version, dump, hostVersionMs, dumpConfigMs, hostProcessInitMs, hostHookSetupMs, compileCacheEnabled }`；
     - 单次等待主进程指令（硬超时 `15,000 ms`，超时或 IPC 断开立即 `process.exit(1)`）。**放行前子进程绝不监听 `30810` 端口、绝不执行业务插件 `apply(ctx)`。**
   - **Phase 3（热态原地服务）**：
     - 收到 `{ channel: 'heluo-verified-serve/1', type: 'proceed-serve' }` 后，恢复正式 Web 服务 `process.argv` 并调用 **第 2 次** `await entry.runCli(options)`；收到 `{ type: 'abort-serve' }` 时立即断开 IPC 并以退出码 `78` 退出。
3. **主进程侧（`proceed-serve` 五合一放行闸门）**：
   - 主进程只有在以下 **5 项条件全部满足** 时才发送 `proceed-serve`：
     1. `assertHostVersion(version, foundation)` 通过；
     2. `verifyFoundationDump(dump, { version: baseVersion, engineering, standalone, inactiveStandalone, webGate: true })` 通过（含 O3 官方行字面量禁用校验）；
     3. `workspaceTreeSha256` 与 `.heluo-enterprise-install.json` 回执一致且 `.heluo-foundation-lock` 不存在；
     4. `await discardRestoredDeliverySecret()` 已完成（日常常态命中 `absent(secretPath)` 快路径，耗时 `< 0.2 ms`、**零额外子进程**；仅当覆盖升级在安装目录重新解出待清理密文文件时，自动在发送 `proceed-serve` 前升级全量资产校验、调用 `--verify-delivery-client-secret` 比对并安全删除密文文件，避免与正式 Host 争抢 `credentials.sqlite` 锁）；
     5. `await cli?.ready` 已落定（确保 `.heluo-iam-cli-target.json` 在 Host 挂载前已就绪）。
4. **上游 `runCli` 可重入契约单测与零侵入回退开关（严守红线 1）**：
   - 在 `PR-1` 中新增针对真实暂存 `@deepseek-ai/dsh` 入口的可重入契约测试：在同一子进程内顺序执行 `--dump-config` 与 `--no-open` Web 启动握手，强制断言 `process.listenerCount('SIGINT' | 'SIGTERM' | 'uncaughtException' | 'unhandledRejection')` 无异常泄漏、`stdout` 流干净输出回环地址、`PORT_CONFLICT` 退出后主进程 `reclaimOccupiedPort()` 自动重试二次握手正常；
   - 保留 `HELUO_DESKTOP_LEGACY_TWO_STEP_VERIFY=1`（及历史 `allowLegacy === true` 自动切换）双进程回退通道：未来升级上游 DSH 版本时若契约单测检出重入不兼容，无需改动上游一行代码即可平滑回退并阻塞升级排查。

## 3. `D-02`：远端更新检查「投机并行、切页汇合」

### 3.1 消除弱网 4 秒前置阻塞并保持强制更新与小游戏抢占闭环

1. **第一级（0 ms 本地同步强拦截）**：进入 `startWorkspace` 立即检查本地 `userData/updates/policy.json` 驱动的 `context.update.updateForce`。若已知当前版本低于强制更新基线，**不派生任何 DSH 子进程**，直接进入 `stageDownloadedUpdate()`。
2. **第二级（远端投机并行 + `deferWorkspaceHandoff` / `loadURL` 前硬汇合）**：
   - 发起 `const pendingUpdateCheck = checkedUpdate === undefined ? bridge.checkBeforeWorkspace() : Promise.resolve(checkedUpdate);`（内部 `prepareUpdater()` 改用轻量 `verifyControlPlane()` 读取 `enterprise-config.json` 与 `.heluo-network-zone.json`，不再阻塞在全包 `.tgz` 哈希上），**不在此处 `await`**，立即向下执行 `await reclaimLeaseOrphan()` 与 `runtime.start()`；
   - 当 `runtime.start()` 取得回环 `launch.href` 后，**在进入 `deferWorkspaceHandoff`（等待小游戏交接）及调用 `workspaceView.webContents.loadURL` 之前**，执行硬汇合 `const checked = await pendingUpdateCheck;`：
     - **常态（>99%）**：内网更新源在 50–300 ms 内早已返回，此处 `updateGateWaitMs = 0 ms`；若返回非强制更新（`checked?.status === 'available'` 且 `force !== true`），将该结果原样传入后续 `afterLoad` 钩子照常触发后台静默 `stageDownloadedUpdate()`；
     - **远端新发强制更新（`checked?.available?.force === true`）**：即使员工此时正在 `statusView` 游玩「小原星跃」等待小游戏，主进程也**立即中止小游戏等待态**、调用 `await stopRuntimeBounded()` 关停后台 Host 子进程并清理 PID 租约，将 `statusView` 切入强制更新下载页——**`workspaceView` 全程零次调用 `loadURL`，旧版工作台前端零执行**。

## 4. `D-03`：解除 `cli.ready` 顶层锁、分级资产校验与轻量核验器拆包

1. **解除 `shell.mjs` 顶层 `await cli.ready` 串行锁**：
   - `shell.mjs` 日常启动分支调用 `cli = bridge.beginCliStartup()` 后立即进入 `bridge.startWorkspace()`，将 `cli?.ready` 移入 `D-01` 的 `proceed-serve` 放行闸门统一汇合，使 CLI 只读检查与 DSH 子进程启动、树哈希、更新请求完全重叠。
2. **分级资产校验（日常启动跳过几十 MB 未消费 `.tgz` 流式重哈希）**：
   - 在 `services/forge-desktop/src/first-run.mjs` 新增 `inspectEmployeeControlPlaneAsync(directory)`：仅校验 `employee-manifest.json`、`SHA256SUMS`、`enterprise-config.json`、`enterprise-plugin/private-release.json`、`installer/init-enterprise-plugin.mjs`、`installer/cli-registration.mjs`、`secrets/secrets-delivery.json` 及当前单平台 CLI 启动器二进制（冷盘流式校验 `< 15 ms`）。
   - 日常只读路径（`resolveUpdater`、`cliRegistrationCurrent`）统一消费 `verifyControlPlane()`；一旦进入首启、重置配置、覆盖升级密文核销（`discardRestoredDeliverySecret` 发现密文存在）或写盘修复 CLI（`repairProfileCli`），自动升级为全量 `verifyFullPayload()` 逐字节核验所有 `.tgz` 与种子归档。
3. **拆出 25 KB 轻量只读核验器 + 滑窗并发 `workspaceTreeSha256`**：
   - 抽离 `services/forge-desktop/src/foundation-verifier-lite.mjs`（约 25 KB，承载 `verifyInstalledFoundation`、`verifyFoundationDump`、`dumpRows`、`workspaceTreeSha256`；由契约单测锁定与 `scripts/init-enterprise-plugin.mjs` 行为逐字等价），使日常启动彻底免于解析 383 KB 全量安装器；
   - 将 `workspaceTreeSha256` 的文件读取窗口提升至 `concurrency = 32` 异步工作池滑窗（消除旧 `batchSize = 8` 逐批栏栅被单个慢文件拖尾的现象）。

## 5. `D-04`：全平台 V8 编译缓存主动刷盘与 Electron 主进程加速

1. **全平台开启 `workspace-loaded` 主动刷盘**：将 `main.mjs` 中仅限 `win32` 的 `flushOnLoad` 放开为全平台 `Boolean(env[COMPILE_CACHE_VARIABLE])`，彻底解决 macOS 与银河麒麟（尤其是国产飞腾/鲲鹏 ARM64 终端）运行期加载插件或收到 `SIGTERM` 退出时未刷写字节码的问题。
2. **Electron 主进程启用 `module.enableCompileCache`**：利用 Electron `44.11.5`（Node `24.22.3`）原生 `node:module` `enableCompileCache(compileCache.directory)`，在 `main.mjs` 首行开启主进程自身字节码缓存，并于首帧后 `+3.0s` 协同刷盘（可通过 `HELUO_DESKTOP_DISABLE_COMPILE_CACHE=1` 一键关闭）。

## 6. `D-05`：双 `WebContentsView` 显式槽位解耦与零白屏原子交接

### 6.1 显式拆分 `statusView` 与 `workspaceView`（解耦 20 处 `context.ui.content` 耦合）

现行 `window-controller.mjs`、`workspace-controller.mjs`、`update-controller.mjs`、`context-action-controller.mjs` 与 `tray-controller.mjs` 共 20 处引用直接读写单一 `context.ui.content`。为防止双视图切换产生悬挂监听器或权限错绑，将 `context.ui` 重构为职责正交的双槽位模型：

1. **`context.ui.statusView`（轻量本地状态与交互遮罩槽位）**：
   - `openWindow()` 时立即创建并置顶挂载，**仅加载受控本地 `status.html`**，独占 `#heluo-*` 状态哈希信号（重试、更新按钮、复制诊断信息、「小原星跃」等待小游戏）及 `statusHealth` 监听。
2. **`context.ui.workspaceView`（持久工作台槽位）**：
   - 在 DSH 子进程启动后的主进程空闲期（`setImmediate`）预先实例化 `WebContentsView`（初始 `setVisible(false)` 置于底层，客户区尺寸随窗口 `resize` 同步），**一次性永久绑定全部工作台专属闭包**：权限守卫（`allowsPermission` / `allowsFullscreen`）、屏幕采集（`displayCapture`）、原生体验注入（`attachNativeUx`）、更新横幅通知（`updateNotice`）、IAM 会话守卫（`iamSession.attachHostWatch`）、会议独立小窗拦截与 `workspaceHealth` 崩溃恢复。
   - 保留 `context.ui.content` 为**只读访问器（getter）**，始终返回当前处于可见态的顶层视图（`workspaceVisible ? workspaceView : statusView`），使窗口聚焦、尺寸同步与深浅色主题广播无需散弹式修改。

### 6.2 严守强制更新红线的后台加载与零白屏瞬切（Zero-Flash Swap）

1. **为什么严禁在 `pendingUpdateCheck` 前导航 `workspaceView`**：Chromium 仅在实际向目标源（`127.0.0.1:30810`）发起导航时才分配对应站点隔离渲染进程；且一旦调用 `loadURL(launch.href)`，工作台前端脚本即开始执行——若此时远端更新检查恰好返回 `force: true`，就会违背「强制更新终端零次加载旧工作台页面（`T-04`）」的安全红线。
2. **精确交接时序**：
   - **Step 1（更新门禁放行后后台导航）**：仅当 `runtime.start()` 返回 `launch.href` **且** `await pendingUpdateCheck` 确认 `force !== true` 后，主进程在仍处于隐藏态的 `workspaceView` 上调用 `loadURL(launch.href)`；此时顶层 `statusView` 继续保持丝滑加载动效（或小游戏画面），彻底遮蔽 Chromium 创建 HTTP 渲染进程、建立连接与解析首屏前端 bundle 的 150–400 ms 空白过渡期！
   - **Step 2（首帧就绪原子显隐切换）**：当 `workspaceView` 确认主文档返回 HTTP 2xx 且触发 `did-finish-load` 后：
     - 若员工未处于「小原星跃」活跃局内，主进程在同一事件循环 tick 内执行 `workspaceView.setVisible(true)`、`statusView.setVisible(false)` 并聚焦 `workspaceView`（将 `statusView` 导航至 `about:blank` 释放帧动画开销，保留轻量壳供后续错误页瞬时复用），实现**零白屏瞬切**；
     - 若员工正在游玩「小原星跃」，`workspaceView` 已在底层 100% 渲染完毕，触发既有 `deferWorkspaceHandoff` 传送门提示，员工点击进入时 **`0 ms` 瞬现已就绪工作台**；
     - 若 `workspaceView` 加载期间发生 `HTTP >= 400`、`did-fail-load` 或 `render-process-gone`，始终保持 `statusView` 在顶层直接呈现对应恢复状态页，绝不闪现半成品白屏（设置 `HELUO_DESKTOP_DISABLE_VIEW_PREWARM=1` 可一键退回单视图模式）。

## 7. `D-06`：插件 `apply` 零同步阻塞、SQLite 域隔离与 `--hidden` 避峰

### 7.1 插件 `apply(ctx)` 惰性化与遵循 `CORP-DSH-ENG-004` 的 SQLite 调优

1. **`apply(ctx)` 零同步磁盘/数据库阻塞**：
   - 清查全仓 `packages/forge-*/src/`（重点覆盖 `forge-plugin-mail`、`forge-plugin-skills-manager`、`forge-plugin-wps`、`forge-plugin-devops-workbench`、`forge-plugin-experts`）：`apply(ctx)` 同步阶段仅允许注册内存路由、服务与工具，**严禁同步执行 `new DatabaseSync(...)`、建表迁移或递归 `readdirSync`**，统一收敛为首次请求触发的单飞 `ensureStore()` 或首帧后 `+1.5s` `setImmediate` 分片预热。
2. **严格遵循 `CORP-DSH-ENG-004` 的 SQLite PRAGMA 作用域与 VDI 边界**：
   - **严禁越界修改安全凭据库**：`@heluo/forge-core-credentials-keychain` 管理的 `credentials.sqlite` 严格维持既有连接、锁与事务契约，不在本方案中篡改其 `synchronous` 或路径；
   - **业务插件自有本地库调优**：仅对各业务插件按照 `CORP-DSH-ENG-004 §3–§4` 自行管理的本地磁盘缓存/同步库（如邮件本地同步库）在惰性建连时配置 `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 0;`，并在 `dispose` 关库前执行毫秒级 `PRAGMA optimize;`；
   - **UNC / SMB 网络盘安全降级（零静默搬迁）**：若检测到业务库路径位于 Windows UNC / SMB 网络共享路径（`\\server\share`），**严禁静默搬迁存量用户数据库路径**，仅在建连时自动将 `journal_mode` 回退为 `DELETE` 并保持 `mmap_size = 0`，防止网络文件系统锁死或原生崩溃。

### 7.2 开机自启（`--hidden`）避峰静默预热（精确对齐 `shell.mjs` 生命周期）

- 锚定真实源码契约：`native-ux-controller.mjs` 在装配期已同步算出 `context.nativeUx.startHidden = isHiddenStartArgv(options.argv)`，`shell.mjs` `boot()` 负责解析右键动作 `launchedAction = parseContextAction(options.argv)` 并调用 `startWorkspace()`。
- **避峰准入条件（4 项必须同时满足）**：
  1. `context.nativeUx.startHidden === true`；
  2. `launchedAction === null`（非文件管理器右键 `--heluo-action` 唤起）；
  3. `requiresFirstRun() === false` 且 `context.update.updateForce !== true`；
  4. `context.menu.tray !== null`（Linux 无系统托盘环境下 `openWindow()` 会自动取消隐藏直接开窗，此时绝不延迟）。
- **执行与抢占唤醒**：满足条件时，`shell.mjs` `boot()` 立即挂载托盘（提示「小原 Work · 准备中」）并设置 `12,000 ms` 避峰定时器后再进入 `beginCliStartup()` + `startWorkspace()`，避开操作系统登录初期的杀软/云盘冷盘风暴；在 12 秒窗口内一旦收到 `second-instance`、托盘点击、全局热键或外部动作，**立即 `clearTimeout`、弹出 `statusView` 并全速拉起工作台**。避峰预热完成后，员工当天首次点击图标仅走 `bridge.reveal()`，窗口呈现 **≤ 50 ms**。

### 7.3 首帧后后台任务串行协调器（消除后台 I/O 自相踩踏）

为避免首帧渲染刚完成时多个后台优化任务同时争抢磁盘与 CPU 导致首轮对话输入卡顿，在桌面壳建立统一的首帧后后台串行协调时间轴（任一时刻遇应用退出或更新交接立即通过 `AbortSignal` 中止）：

| 相对 `workspace.loaded` 时刻 | 执行主体 | 后台任务 | 互斥与资源保护规则 |
|---|---|---|---|
| `t = 0.0 s` | 主进程 | `exposePendingCli()` → `reconcileUserPlugins()` | 沿用既有 `.heluo-foundation-lock` 顺序收敛 CLI 暴露与用户自装插件对账 |
| `t = +1.5 s` | DSH Host 子进程 | 已启用业务插件 `setImmediate` 分片惰性打开本地 SQLite | 每次让出事件循环，单分片耗时 `< 10 ms`，被真实请求提前触发时复用同一单飞 Promise |
| `t = +3.0 s` | Host 子进程 + 主进程 | 全平台 `module.flushCompileCache()` | 双端将启动期新编译字节码落入本机非漫游缓存盘 |
| `t = +4.0 s` | 独立 `ELECTRON_RUN_AS_NODE` 低优子进程（仅 `win-x64`） | `python-runtime.tar.zst` 首次物化（已就绪则 `< 1 ms` `cache-hit` 结束） | 必须等 `t = 0.0 s` 的 `.heluo-foundation-lock` 任务空闲后才启动；独立进程运行，Electron 主线程与 Web Host 零阻塞 |
