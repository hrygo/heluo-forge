# 可观测性指标、CI 性能棘轮门禁与三平台实机验收规范

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055E |
| 文档名称 | 可观测性指标、CI 性能棘轮门禁与三平台实机验收规范 |
| 版本 | V1.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（建立静态性能预算棘轮门禁，完成 13 项离线故障注入单测与三平台 5 冷 / 5 热实机对照验收） |

> 所属主计划：[小原 Work 桌面端首装、首启与日常启动提速实施方案](../2027-01-02-desktop-install-and-startup-speed-optimization-plan.md)（CORP-DSH-PLAN-055）。
> 编制依据：[桌面壳可观测性与诊断日志](../../design/services/desktop-shell/04-observability.md)（CORP-DSH-DESIGN-025D）、[桌面壳测试矩阵与未决事项](../../design/services/desktop-shell/06-testing-and-open-issues.md)（CORP-DSH-DESIGN-025F）、[工程检查约定](../../engineering/development-conventions.md)、[PLAN-055 的 EGM 评审与处置](../../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及 `config/resident-context-budget.json` 棘轮治理范式。
> 关联文档：[业界最佳实践与基线诊断](01-industry-benchmarks-and-baseline-diagnosis.md)（CORP-DSH-PLAN-055A）、[首装提速专项方案](02-first-install-io-and-packaging-plan.md)、[首启初始化提速专项方案](03-first-launch-bootstrap-and-profile-plan.md)、[日常启动与渲染提速专项方案](04-daily-startup-critical-path-and-renderer-plan.md)。

## 1. 全链路可观测性埋点规范（严格脱敏）

遵循 `services/forge-desktop/src/log.mjs` 脱敏不变量（不记录宿主机用户路径、查询参数、`token=` 或企业私有地址），对首装、首启与日常启动日志做结构化对齐，确保每一毫秒变化均可精确归因。

### 1.1 三阶段核心指标字典

| 日志事件 | 新增 / 强化字段 | 类型 / 枚举值 | 归因用途 |
|---|---|---|---|
| `install.timing`（`diagnostic.mjs` 消费 `install-timing.json`） | `extractedFileCount` / `extractedBytes` / `extractThroughputMiBps` | 整数 / 整数 / Node 侧计算浮点数 | 验证 `I-01` Python 归档化后 NSIS 实际落盘文件数削减，以及不同终端磁盘与杀软下的真实写入吞吐（规避 NSIS 32 位整数溢出） |
| `first-run.done`（事件日志） | `profileSeedMode` | `'seed' \| 'pnpm' \| 'disabled'` | 验证 `F-02` 全新首启是否命中预烘焙 `profile-seed-<zone>.tar.zst` 秒级展开，或走存量 `pnpm` 升级链 |
| `first-run.done`（事件日志） | `preflightMode` | `'batched' \| 'legacy'` | 验证 `F-01` 存量升级首启三合一预检子进程是否生效 |
| `first-run.done`（事件日志） | `archiveStageMode` | `'hardlink' \| 'copy'` | 验证 `F-03a` 同卷零拷贝硬链接命中率与跨卷回退情况 |
| `first-run.done`（事件日志） | `suitePinSkipped` | 布尔 | 验证 `F-02` 存量升级在套件链接已就绪时是否成功省去二次 `pnpm install` |
| `startup.timing`（事件日志） | `verifyMode` | `'single-process' \| 'two-step' \| 'legacy'` | 验证 `D-01` 单进程「核验即启动」是否生效 |
| `startup.timing`（事件日志） | `assetsVerifyScope` | `'control-only' \| 'full'` | 验证 `D-03` 日常启动是否跳过未消费大 `.tgz` 流式重哈希（覆盖升级存在残余密文时自动记为 `'full'`） |
| `startup.timing`（事件日志） | `updateGateWaitMs` | 整数（毫秒） | 验证 `D-02` 投机并行后在切页/小游戏交接前实际等待更新源的残余耗时（正常应为 `0`） |
| `startup.timing`（事件日志） | `rendererPrewarmHit` / `viewSwapMs` | 布尔 / 整数 | 验证 `D-05` 隐藏 `workspaceView` 遮罩加载命中与原子显隐切换耗时 |
| `startup.timing`（事件日志） | `mainCompileCacheEnabled` | 布尔 | 验证 `D-04` Electron 主进程自身 V8 编译缓存启用状态 |
| `python-runtime.materialize`（事件日志） | `trigger` / `status` / `extractMs` | `'idle' \| 'on-demand'` / `'cache-hit' \| 'extracted' \| 'failed'` / 整数 | 验证 `I-01` Windows Python 运行时独立进程预热、`child_process` 锁等待兜底与跨升级缓存复用 |

## 2. CI 性能与载荷棘轮门禁（Performance Ratchet Gate）

对标仓库现有的 `config/resident-context-budget.json`（常驻上下文 Token 棘轮），新增桌面端打包与启动静态棘轮门禁，**防止后续功能 PR 无意间重新引入散装小文件风暴、破坏受控文件保真或引入启动期同步阻塞**。

### 2.1 预算配置声明（`config/desktop-perf-budget.json`）

| 预算维度 | 预算键名 | 门禁阈值（随波次单向收紧） | 拦截的劣化行为 |
|---|---|---|---|
| **Windows 归档外落盘文件上限** | `maxOnDiskResourcesFiles.win-x64` / `maxInstdirFiles.win-x64` | `PR-8` 落地后 `resources/` **≤ 450**、整包 `$INSTDIR` **≤ 550**（基线 ~2,850 / ~2,900） | 拦截新增未归档运行时目录或数百文件散装依赖树进入 `extraResources` / `asarUnpack` |
| **主进程启动静态本地模块数** | `maxMainStaticModules` | `PR-7`（`I-03`）落地后 **≤ 8**（含 `FOUNDATION_SHELL_FILES` 保真外部引用） | 拦截主进程顶层静态引入重型业务依赖、破坏懒加载 chunk 分块或破坏 `FOUNDATION_SHELL_FILES` 恒等门禁 |
| **只读核验器体积上限** | `maxVerifierLiteBytes` | `PR-4`（`D-03b`）落地后 **≤ 40,960**（40 KiB） | 防止 `foundation-verifier-lite.mjs` 重新耦合进 383 KB 全量安装器 |
| **日常冷启子进程派生上限** | `maxDailyBootSpawns` | `PR-1` + `PR-2` 落地后 **`= 1`**（`envSource=cache`、`cliRegistrationCurrent=true` 且无覆盖升级残余密文时） | 在桌面壳集成单测中精确计数 `spawn`/`execFile` 调用，多出任何一次额外子进程即测试失败 |
| **插件 `apply()` 同步阻塞守卫** | `forbidSyncSqliteInApply` | `PR-6`（`D-06`）落地后 **`true`（0 违规）** | 静态扫描 `packages/forge-*/src/`，禁止在 `apply(ctx)` 顶层同步执行 `new DatabaseSync` 或递归 `readdirSync` |

### 2.2 检查脚本接入

新增离线零依赖检查脚本 `scripts/check-desktop-perf-budget.mjs` 并接入 `package.json` 的 `pnpm check:static` 与全量 `pnpm check`：只减不增（棘轮原则），确需上调预算须在独立架构评审中附实机耗时影响报告。

## 3. 离线自动化回归与故障注入测试矩阵（13 项必测负例）

所有优化 PR 合入前必须满足「未修/变异时失败、实现后通过」的确定性测试要求，重点覆盖以下 **13 项边界与对抗场景**：

| 编号 | 对应方案 | 故障注入 / 对抗场景 | 必须成立的断言判据（Fail-Closed） |
|---|---|---|---|
| `T-01` | `D-01` | 篡改 `profile/node_modules/@heluo/forge-enterprise-bundle` 任意文件 1 字节，或遗留旧 `runtime-pid.json` 孤儿租约 | 旧租约在 `runtime.start()` 前被干净回收（新租约零误删）；`workspaceTreeSha256` 不匹配 → 主进程发 `abort-serve` 终止子进程 → **30810 端口零监听** → 停在 `WORKSPACE_FOUNDATION_UNVERIFIED` |
| `T-02` | `D-01` | 伪造配置使 O3 官方行未停用，或在真实暂存 `@deepseek-ai/dsh` 上验证 `--dump-config` → `serve` 二次 `runCli` 重入及 `PORT_CONFLICT` 重试 | 非法配置在收到 `proceed-serve` 前即被拒绝退出；合法重入测试断言信号/异常监听器零泄漏、`stdout` 干净输出回环地址且端口冲突重试握手成功 |
| `T-03` | `D-01` | 子进程在发送 `preflight-dump` 前崩溃、挂起超过 15 秒未发 IPC，或覆盖升级后安装目录存在残余交付密文文件 | 崩溃/超时按 `EXITED_BEFORE_READY` / `START_TIMEOUT` 有界收敛；存在残余密文时 `discardRestoredDeliverySecret` 在 `proceed-serve` **之前**自动升级全量校验、完成比对并删除密文，与 Host 零 `credentials.sqlite` 锁冲突 |
| `T-04` | `D-02` + `D-05` | Host 子进程 `400 ms` 快速就绪（含员工正处于等待小游戏内），远端更新源 `1,500 ms` 返回 `force: true` 强制更新 | **`workspaceView` 零次调用 `loadURL(127.0.0.1:30810)`**；等待小游戏被即时中止；后台 Host 被 `stopRuntimeBounded()` 干净关停清租约；`statusView` 切入强制更新下载页 |
| `T-05` | `D-02` | 本地 `updates/policy.json` 已记录低于 `minSupportedVersion`，同时断网 | 启动 `0 ms` 直接拦截在 `UPDATE_REQUIRED`，**不派生任何 DSH 子进程** |
| `T-06` | `D-03` | 日常启动 `verifyControlPlane` 通过，但触发 `repairProfileCli` 写盘修复时某 `.tgz` 损坏 | 只读阶段快速通过；一旦进入写盘修复，自动升级 `verifyFullPayload` 并精准抛出 `ASSETS_INVALID` |
| `T-07` | `D-05` | 隐藏态 `workspaceView` 加载期间发生 `render-process-gone`、返回 HTTP 500，或后续工作台触发权限/屏幕共享/原生菜单事件 | 失败时不闪现白屏，保持 `statusView` 顶层显示 `WORKSPACE_HTTP_ERROR` 并支持重试；成功切换后 20 处控制器交互全部精确命中 `workspaceView` |
| `T-08` | `D-06` | `--hidden` 开机自启处于 12 秒避峰等待期第 2 秒时双击图标，或以 `--heluo-action` 右键菜单直接拉起 | 双击即刻 `clearTimeout` 弹出 `statusView` 全速启动；`--heluo-action`、首启、强更或无托盘环境 `0 ms` 直接跳过 12 秒延迟 |
| `T-09` | `F-01` | 宿主版本与底座声明的 `verifiedDsh` 不一致，或受管 `pnpm` 版本不匹配 | `--heluo-init-preflight` 单进程内即刻拦截，分别返回精确的 `HOST_VERSION_UNVERIFIED` / `PNPM_VERSION_UNVERIFIED`，不创建残缺 profile |
| `T-10` | `F-02` | 全新首启展开 `profile-seed-<zone>.tar.zst` 时归档损坏或中途强杀；以及存量升级后立即触发 `prepareDesktopRollback` | 种子损坏立即清理 `.seed-<uuid>` 临时目录并拒绝（或受控回退）；成功展开后无宿主机路径残留，全部 `disabledExtensions` 均在 `dependencies` 中且回滚快照 100% 校验通过 |
| `T-11` | `F-03a` | `stageDesktopArchive` 在跨分区（`EXDEV`）或 Linux `/opt` root 受保护目录（`EPERM`）执行硬链接 | 自动无感回退 `writeFileSync` + `renameSync` 原子拷贝，产物 SHA-256 校验通过且不抛异常 |
| `T-12` | `F-03b` + `D-06` | `--deliver-all-secrets` 中第 2 条普通凭据写入失败；以及业务插件 SQLite 路径位于 UNC/SMB 共享盘 | IAM 密钥与已成功凭据按各自专用端口独立保留、仅清理已成功项的源密文文件，不跨表混绑事务；UNC/SMB 路径自动回退 `journal_mode = DELETE` 且不静默搬迁用户既有数据库 |
| `T-13` | `I-01` + `I-03` | Windows 后台提取子进程解压 `python-runtime.tar.zst` 进行到 50% 时 Host `child_process.spawn` 请求 `python.exe`；以及 `afterPack` 篡改 `FOUNDATION_SHELL_FILES` 或 `python-runtime.tar.zst` 1 字节 | `spawn` 自动等待 `.extract.lock` 完成后成功执行，主线程零卡顿；归档含越界 symlink 或 `afterPack` 任意受控文件字节漂移时构建立即报错阻断 |

## 4. 三平台受控实机 A/B 验收规程

性能承诺不得以开发机单次热缓存数据替代，必须在目标成品安装包上按统一规程取证：

### 4.1 采样方法

1. **受控双盲对照**：基于同一业务提交分别构建基线包与优化包，在同一台目标物理机/虚拟桌面、相同杀软策略与网络环境下测试。
2. **每项采集 5 次取中位数（P50）与最差值（P95/Max）**：
   - **首装耗时**：全新卸载清理（删除安装目录与 `%LOCALAPPDATA%\heluo-forge`）后连续测 5 次完整安装；覆盖升级另测 5 次同小版本重装（验证 `office-engine` 与 `python-runtime` 跨升级 `< 1 ms` `cache-hit`）。
   - **首启耗时**：分别测量「全新首启（清空 `$DSH_HOME/profiles/heluo-desktop` 与 `userData/first-run.json`，验证 `profileSeedMode='seed'`）」与「存量升级首启（保留已有 profile 执行覆盖升级）」各 5 次至工作台可交互。
   - **日常冷启动耗时**：完成首启后，每次通过托盘「退出」彻底结束所有进程，间隔 10 秒后重新启动，连续采集第 2–6 次启动的 `startup.timing` 日志。

### 4.2 目标终端矩阵与通过阈值

| 目标环境 | 硬件与安全软件基线要求 | 首装验收阈值 | 首启验收阈值 | 日常冷启验收阈值 |
|---|---|---|---|---|
| **Windows 10 / 11 x64 企业终端（含 VDI）** | 开启 Windows Defender（`MsMpEng.exe`）或企业标准 EDR 实时防护 | 解压耗时下降 **≥ 40%**；归档外落盘总文件数 **≤ 550**（`resources/` **≤ 450**） | 全新首启 `profileSeedMode='seed'` 子进程 **≤ 2 次**、耗时下降 **≥ 60%**；存量升级子进程 **≤ 4 次**、耗时下降 **≥ 35%** | `verifyMode='single-process'`、日常 `spawn = 1`；`bootMs` P50 下降 **≥ 45%**；4s 慢更新源下不阻塞 Host 启动且 `force:true` 零次加载工作台 |
| **银河麒麟桌面操作系统 V10（aarch64 / x86_64）** | 国产飞腾/鲲鹏 ARM64 及 x86_64 试点标准机型（含统信 UOS 20 兼容校验） | 默认 `'gz'` DEB 包在麒麟 V10 与 UOS 20 100% 安装通过，解包墙钟较 `xz` 下降 **≥ 45%**（专包 `--deb-compression zstd` 下降 **≥ 70%**） | 全新首启种子展开至登录页无卡死，回滚材料完整 | 全平台 `flushCompileCache` 生效后，第 3 次启动较第 1 次 `hostReadyMs` 下降 **≥ 40%** |
| **macOS arm64** | Apple Silicon，开启 Gatekeeper 标准隔离测试环境 | `ULFO` DMG 挂载与拖入拷贝耗时较 `UDBZ` 下降 **≥ 50%** | 模拟 IAM 首启至首条模型回复全绿 | `bootMs` P50 下降 **≥ 35%**，`statusView` 切入 `workspaceView` 零白屏闪烁 |

验收取证报告统一归档至 `docs/design/verification/desktop-startup-and-install-speed.md`（免受控编号），全部门禁达标后再统一同步桌面壳设计子文档 `CORP-DSH-DESIGN-025A/C/D/E/F`。
