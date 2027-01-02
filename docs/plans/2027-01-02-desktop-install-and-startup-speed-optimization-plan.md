# 小原 Work 桌面端首装、首启与日常启动提速实施方案

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055 |
| 文档名称 | 小原 Work 桌面端首装、首启与日常启动提速实施方案 |
| 版本 | V1.2.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（1+5 体系化方案；经 EGM 对抗评审收敛，保持 Foundation v1、forge-iam、CORP-DSH-ENG-004 与 P12 不变量，按棘轮预算与实机 A/B 验收） |

> 编制依据：[河洛桌面壳详细设计](../design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[桌面壳启动流程与失败模式](../design/services/desktop-shell/03-lifecycle-and-failure-modes.md)（CORP-DSH-DESIGN-025C）、[桌面壳打包、升级与回退](../design/services/desktop-shell/05-packaging-and-updater.md)（CORP-DSH-DESIGN-025E）、[内置运行时实现与验证记录](../design/verification/desktop-primary-runtime.md)、[DSH 插件高阶规范](../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003 P12）、[SQLite 存储扩展与使用规范](../engineering/sqlite-storage-conventions.md)（CORP-DSH-ENG-004）、[PLAN-055 的 EGM 评审与处置](../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及仓库 `v0.3.2-alpha-9.7` 源码核验。
>
> 关联文档：[总体架构](../architecture/platform-architecture.md)、[需求基线](../requirements/requirements-baseline.md)、[桌面捆绑打包计划](2026-11-19-desktop-bundle-packaging.md)、[启动旅程与体验升级方案](2026-12-01-app-launch-journey-and-ux-upgrade.md)。

## 1. 方案总纲与 `1+5` 文档架构

本文件是小原 Work 桌面端**首装、首启、日常启动**全生命周期提速工程的顶层统筹主计划（`1`），负责定义总体量化目标、不可突破的架构安全红线、跨阶段协同逻辑与三波次 8 个独立 PR 的推进拓扑；具体调研基准、源码级协议设计与验收细则按高内聚子域拆分为 **5 份专题子方案（`N=5`）**，并附独立 [EGM 评审与处置记录](../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)：

| 编号 | 专题子方案 | 核心解决域与关键交付物 |
|---|---|---|
| `CORP-DSH-PLAN-055A` | [业界最佳实践调研与河洛全链路耗时基线诊断](desktop-install-and-startup-speed-optimization/01-industry-benchmarks-and-baseline-diagnosis.md) | 对标 VS Code / Slack / Notion / Electron 44（Node 24）最佳实践、NTFS + `WdFilter` 小文件规律、`zstd`/`ULFO` 编码基准与 SQLite VDI 边界；精确冻结现行 ~2,900 个落盘文件、首启 12 次子进程派生与日常双 DSH 串行冷启台账 |
| `CORP-DSH-PLAN-055B` | [首装与覆盖升级提速专项方案：小文件归档化、解压算法分级与 EDR 友好交付](desktop-install-and-startup-speed-optimization/02-first-install-io-and-packaging-plan.md) | `I-01` Windows `primary-runtime` Python `tar.zst` 归档与独立低优子进程后台/`child_process` 锁等待按需物化（少写 2,432 个小文件，跨升级零解压复用）；`I-02` macOS DMG 改 `ULFO`、Linux DEB 默认 `'gz'` 兼顾 `--deb-compression zstd`、NSIS 多线程直解与构建期整数回执；`I-03` 保留 `FOUNDATION_SHELL_FILES` 逐字节恒等的桌面壳 `esbuild` 预打包；`I-04` 代码签名与企业 EDR 目录信任指引 |
| `CORP-DSH-PLAN-055C` | [首启初始化提速专项方案：子进程合批、预烘焙离线种子与域隔离入库](desktop-install-and-startup-speed-optimization/03-first-launch-bootstrap-and-profile-plan.md) | `F-01` `--heluo-init-preflight` 三合一单进程预检建库；`F-02` 全新首启采用构建期预烘焙离线种子 `profile-seed-<zone>.tar.zst` 秒级原子展开（彻底规避运行期在线 `pnpm` 改写 `node_modules` 的 Windows 锁冲突），存量升级按需跳过无差异 `pinSuiteMembers` 二次 `install`；`F-03` `stageDesktopArchive` 同卷硬链接零拷贝与遵循 `CORP-DSH-ENG-004` 域隔离的 `--deliver-all-secrets` 单进程入库；`F-04` 首启子进程退出前刷写编译缓存 |
| `CORP-DSH-PLAN-055D` | [日常启动关键路径与渲染首帧提速专项方案：核验启动合一、并发门禁与显式双视图](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md) | `D-01` `--heluo-verified-serve` 单进程「核验即启动」（前置完成旧租约回收、放行前收口 `discardRestoredDeliverySecret`，附真实 `runCli` 可重入契约单测与双进程回退开关）；`D-02` 远端更新投机并行并在 `deferWorkspaceHandoff` / `loadURL` 前硬汇合；`D-03` `cli.ready` 并行化、控制面轻量校验与 25 KB 只读核验器拆包；`D-04` 全平台主动刷盘 + 主进程 `enableCompileCache`；`D-05` `statusView` / `workspaceView` 显式双槽位零白屏交接；`D-06` 插件 `apply` 零同步阻塞、业务库 `WAL` 域隔离、`--hidden` 12s 避峰与首帧后后台任务协调器 |
| `CORP-DSH-PLAN-055E` | [可观测性指标、CI 性能棘轮门禁与三平台实机验收规范](desktop-install-and-startup-speed-optimization/05-observability-ratchet-gates-and-acceptance.md) | 脱敏日志扩展字典、`config/desktop-perf-budget.json` 静态性能棘轮门禁（限制归档外文件数、主进程静态模块数、日常启动子进程数 `=1`、插件 `apply` 禁同步 SQLite）、13 项对抗故障注入单测与三平台 5 冷 / 5 热实机验收规程 |

## 2. 核心设计结论与量化目标矩阵

### 2.1 四大场景端到端提速目标

| 场景 | 现行核心瓶颈（`v0.3.2-alpha-9.7`） | 核心架构破局手段 | 目标改善幅度（同机受控 A/B P50） |
|---|---|---|---|
| **首装与覆盖升级** | Windows `primary-runtime/dependencies/python` 散装落盘 2,433 个小文件（全包落盘约 2,900 个文件）触发杀软逐句柄扫描；`compression: 'maximum'` 致 macOS 落入单核 `bzip2`（`UDBZ`）、Linux 落入慢速 `xz` | Windows Python 载荷压入单一 `tar.zst` 于首帧后独立进程预热/`child_process` 锁等待按需物化且跨升级复用；macOS DMG 改 `ULFO`（LZFSE）；Linux DEB 默认 `'gz'` 并支持 `--deb-compression zstd` | Windows 归档外落盘总文件数降至 **≤ 550 个**（`resources/` 内 **≤ 450 个**，减少 2,432 个 Python 小文件）；三端解包安装提速 **40%–65%** |
| **全新首启与覆盖升级首启** | 全新首启串行经历 12 次子进程派生（含 DSH → `pnpm` 二跳）、`.tgz` 暂存双写、`pinSuiteMembers` 二次 `pnpm install`，首启未刷盘 V8 缓存 | 全新首启直接原子展开构建期预烘焙种子 `profile-seed-<zone>.tar.zst`；存量升级采用 `--heluo-init-preflight` 合批、`fs.linkSync` 硬链接暂存、按需跳过 `pinSuiteMembers`；全量密钥单进程域隔离入库并主动 `flushCompileCache` | 全新首启子进程冷启压降至 **≤ 2 次**（耗时缩短 **60%–75%**）；存量升级首启子进程降至 **≤ 4 次**（耗时缩短 **35%–50%**） |
| **日常冷启动** | `--heluo-verify` 与 Web Host **串行加载两遍完整 DSH**；`checkBeforeWorkspace` 最长前置硬卡 4 秒；`cli.ready` 顶层阻塞并重算全包 `.tgz` 哈希；切页时刻在单视图现场跨源切换并重建渲染进程 | `--heluo-verified-serve` 单进程「核验即启动」；更新请求与 Host 启动并行、切页及小游戏交接前硬汇合；控制面轻量校验 + 25 KB 核验器拆包；全平台 + 主进程编译缓存；`statusView` 遮罩下 `workspaceView` 后台加载完首帧后原子显隐瞬切 | 日常冷启子进程派生严格 **`= 1` 次**；`bootMs` 缩短 **45%–60%**，弱网下消除最长 4 秒前置阻塞，切页零白屏闪烁 |
| **日常热唤起** | 开机 `--hidden` 立即拉起易与系统登录期杀软/网盘抢占冷盘 I/O | `--hidden` 模式（非右键动作、非首启、非强制更新）引入 12 秒避峰静默预热，用户任意交互即刻抢占取消延迟 | 员工日常首次点击图标走 `bridge.reveal()`，窗口呈现 **≤ 50 ms** |

### 2.2 五条不可妥协的工程与安全红线

1. **零侵入上游 DSH 源码**：所有合批与生命周期钩子均限制在 `services/forge-desktop/`、`packages/forge-core-iam/bin/heluo-forge.mjs`、`scripts/` 与公开 `runCli({ packageManager })` / `--patch` 边界内，绝不修改 `@deepseek-ai/dsh`。
2. **受管底座 `Foundation v1` 门禁 100% 等价**：`--heluo-verified-serve` 在主进程完成 `reclaimLeaseOrphan`、`workspaceTreeSha256`、`.heluo-foundation-lock` 检查、`discardRestoredDeliverySecret`、`cli?.ready` 及 `verifyFoundationDump` 并显式发送 `proceed-serve` 前，子进程绝不监听 `30810` 端口、绝不激活业务插件。
3. **强制更新与 `forge-iam` 零绕过**：本地 `updates/policy.json` 强制策略 0 ms 前置阻断；远端投机并行检查在 `deferWorkspaceHandoff` 及 `workspaceView.webContents.loadURL` **之前**硬汇合，一旦返回 `force: true` 立即关停后台子进程并切入强制更新页，旧版工作台前端零加载、零执行。
4. **严格遵守 `CORP-DSH-ENG-003 P12` 与 `CORP-DSH-ENG-004` 存储规范**：启动与插件 `apply(ctx)` 主路径零同步网络请求、零外部 CLI 探测、零同步 SQLite 建连/迁移；凭据批量入库严格保持 IAM 专用端口与通用凭据端口的独立事务边界，业务插件 `WAL` 调优绝不触碰 `credentials.sqlite` 或静默搬迁存量用户数据库路径。
5. **只读运行期 `node_modules` 与异常中断幂等自愈**：严禁在 Web Host 运行期间后台运行 `pnpm` 改写活跃 `profiles/heluo-desktop/node_modules`；预烘焙种子展开、硬链接暂存与 Windows Python 后台物化全部采用同卷临时目录 + 文件锁 + 原子 `rename` 保护，任意时刻断电或强杀后下次启动均可无损自愈。

## 3. 全景演进路线与三波次 8-PR 依赖拓扑

按投入产出比（ROI）与模块正交解耦原则编排为三个波次共 **8 个独立可合入、独立可回退 PR**。依据仓库并行维护规范，各代码 PR 仅附 `changelog.d/` 碎片与各自模块单测，波次收口后统一同步设计子文档与实机验证记录：

```mermaid
gantt
  title 小原 Work 首装、首启与日常启动提速三波次 8-PR 路线图
  dateFormat  YYYY-MM-DD
  axisFormat  %m-%d
  section Wave 1 日常冷启削峰
  PR-1 单进程核验即启动与可重入契约测试 (D-01)          :w1p1, 2027-01-03, 3d
  PR-2 投机并行更新门禁与控制面轻量资产校验 (D-02/D-03a) :w1p2, 2027-01-03, 3d
  PR-3 全平台主动刷盘与主进程 V8 编译缓存 (D-04/F-04)    :w1p3, 2027-01-04, 2d
  section Wave 2 首启种子化与双视图交接
  PR-4 首启预检合批+硬链接+域隔离密钥+轻量核验器 (F-01/F-03/D-03b) :w2p4, after w1p1 w1p2, 3d
  PR-5 预烘焙离线 Profile 种子与套件增量收敛 (F-02)       :w2p5, after w2p4, 4d
  PR-6 显式双 WebContentsView 与插件懒加载避峰协调 (D-05/D-06) :w2p6, after w1p2 w1p3, 4d
  section Wave 3 壳层打包、首装归档与长效棘轮
  PR-7 桌面壳源码 esbuild 保真预打包与 pnpm 裁剪 (I-03)   :w3p7, after w2p4 w2p6, 3d
  PR-8 Win Python 归档物化+多端压缩分级+性能棘轮 (I-01/I-02/I-04/055E) :w3p8, after w2p5 w3p7, 4d
```

| 波次 | PR 编号 | 前置依赖 | 对应方案条目 | 核心变更范围 | 独立回退 / 熔断开关 |
|---|---|---|---|---|---|
| **Wave 1** | **PR-1** | 无 | `D-01`（见 [055D §2](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md#2-d-01单进程核验即启动--heluo-verified-serve)） | `embedded-cli.mjs`、`runtime.mjs`、`workspace-controller.mjs`、`startup-timing.mjs` | `HELUO_DESKTOP_LEGACY_TWO_STEP_VERIFY=1` |
| **Wave 1** | **PR-2** | 无 | `D-02` + `D-03a`（见 [055D §3–§4](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md#3-d-02远端更新检查投机并行切页汇合)） | `shell.mjs`、`workspace-controller.mjs`、`update-controller.mjs`、`asset-verifier.mjs`、`first-run.mjs` | 写盘/覆盖升级恢复密文时自动升级全量校验；`force:true` 在 `loadURL` 前硬阻断 |
| **Wave 1** | **PR-3** | 无 | `D-04` + `F-04`（见 [055D §5](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md#5-d-04全平台-v8-编译缓存主动刷盘与-electron-主进程加速)） | `compile-cache.mjs`、`main.mjs`、`embedded-cli.mjs` | `HELUO_DESKTOP_DISABLE_COMPILE_CACHE=1` |
| **Wave 2** | **PR-4** | `PR-1`、`PR-2` | `F-01` + `F-03` + `D-03b`（见 [055C §2、§4](desktop-install-and-startup-speed-optimization/03-first-launch-bootstrap-and-profile-plan.md#2-f-01首启预检与模板创建单进程合批--heluo-init-preflight)、[055D §4](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md#4-d-03解除-cliready-顶层锁分级资产校验与轻量核验器拆包)） | `embedded-cli.mjs`、`foundation-verifier-lite.mjs`、`scripts/init-enterprise-plugin.mjs`、`packages/forge-core-iam/bin/heluo-forge.mjs` | 按 `CAPABILITIES` 协商兼容旧命令；跨卷硬链接自动回退原子拷贝 |
| **Wave 2** | **PR-5** | `PR-4` | `F-02`（见 [055C §3](desktop-install-and-startup-speed-optimization/03-first-launch-bootstrap-and-profile-plan.md#3-f-02预烘焙离线-profile-种子与套件增量收敛)） | `scripts/stage-profile-seed.mjs`、`scripts/init-enterprise-plugin.mjs`、`services/forge-desktop/src/first-run.mjs` | `HELUO_DESKTOP_DISABLE_PROFILE_SEED=1` 一键回退离线 `pnpm` 装配链 |
| **Wave 2** | **PR-6** | `PR-2`、`PR-3` | `D-05` + `D-06`（见 [055D §6–§7](desktop-install-and-startup-speed-optimization/04-daily-startup-critical-path-and-renderer-plan.md#6-d-05双-webcontentsview-显式槽位解耦与零白屏原子交接)） | `window-controller.mjs`、`workspace-controller.mjs`、`shell.mjs`、`packages/forge-plugin-*/src/` | `HELUO_DESKTOP_DISABLE_VIEW_PREWARM=1`；任意用户交互即刻抢占取消 `--hidden` 12s 延迟 |
| **Wave 3** | **PR-7** | `PR-4`、`PR-6` | `I-03`（见 [055B §4](desktop-install-and-startup-speed-optimization/02-first-install-io-and-packaging-plan.md#4-i-03桌面壳源码-esbuild-预打包与受控文件保真)） | `scripts/bundle-desktop-shell.mjs`、`scripts/lib/desktop-payload.mjs`、`scripts/lib/desktop-archive.mjs`、`scripts/stage-primary-runtime.mjs` | `--no-bundle-shell` / `HELUO_DESKTOP_NO_BUNDLE_SHELL=1` 回退散装源码构建 |
| **Wave 3** | **PR-8** | `PR-5`、`PR-7` | `I-01` + `I-02` + `I-04` + 棘轮门禁（见 [055B §2–§3](desktop-install-and-startup-speed-optimization/02-first-install-io-and-packaging-plan.md#2-i-01primary-runtime-python-载荷归档化与后台按需透明物化)、[055E §2](desktop-install-and-startup-speed-optimization/05-observability-ratchet-gates-and-acceptance.md#2-ci-性能与载荷棘轮门禁performance-ratchet-gate)） | `scripts/stage-primary-runtime.mjs`、`python-runtime-archive.mjs`、`build-desktop-installer.mjs`、`diagnostic.mjs`、`config/desktop-perf-budget.json`、`scripts/check-desktop-perf-budget.mjs` | `--python-archive`（默认仅 `win-x64` 开启）；`--deb-compression <gz\|zstd\|xz>`（默认 `gz`） |

## 4. 放行与完成标准

任何单一波次或整体方案宣称完成，必须同时具备以下三项可复核证据（细则见 [055E](desktop-install-and-startup-speed-optimization/05-observability-ratchet-gates-and-acceptance.md)）：

1. **门禁与对抗单测全绿**：`pnpm check`（含新增的 `check-desktop-perf-budget.mjs` 棘轮门禁）及 `T-01`–`T-13` 共 13 项负向故障注入回归全部通过；
2. **受控冷/热实机样本达标**：在 Windows x64（开启 Defender / 企业 EDR）、银河麒麟 V10（ARM64/x86_64）与 macOS arm64 上采集同一提交基线前后的各 5 次冷/热样本，达到 §2.1 中位数改善阈值且零新增崩溃或门禁漏放；
3. **验证文档闭环**：实测耗时分布与机器环境证据写入 `docs/design/verification/desktop-startup-and-install-speed.md`，并同步更新受控桌面壳设计子文档。
