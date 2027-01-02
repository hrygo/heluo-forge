# 首装与覆盖升级提速专项方案：小文件归档化、解压算法分级与 EDR 友好交付

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055B |
| 文档名称 | 首装与覆盖升级提速专项方案：小文件归档化、解压算法分级与 EDR 友好交付 |
| 版本 | V1.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（保持载荷 SHA-256 严格验锁、FOUNDATION_SHELL_FILES 逐字节保真与 afterPack 核对，Windows 首装散装小文件下降 ≥ 80%） |

> 所属主计划：[小原 Work 桌面端首装、首启与日常启动提速实施方案](../2027-01-02-desktop-install-and-startup-speed-optimization-plan.md)（CORP-DSH-PLAN-055）。
> 编制依据：[桌面壳打包、升级与回退](../../design/services/desktop-shell/05-packaging-and-updater.md)（CORP-DSH-DESIGN-025E）、[内置运行时实现与验证记录](../../design/verification/desktop-primary-runtime.md)、[业界最佳实践与基线诊断](01-industry-benchmarks-and-baseline-diagnosis.md)（CORP-DSH-PLAN-055A）、[PLAN-055 的 EGM 评审与处置](../../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及 `scripts/stage-primary-runtime.mjs`、`scripts/build-desktop-installer.mjs`、`scripts/lib/desktop-archive.mjs` 源码。
> 关联文档：[河洛桌面壳详细设计](../../design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[首启初始化提速专项方案](03-first-launch-bootstrap-and-profile-plan.md)、[可观测性与验收规范](05-observability-ratchet-gates-and-acceptance.md)。

## 1. 设计目标与边界

首装与覆盖升级的优化目标是**将 Windows 安装器写入磁盘的归档外文件总数压降至 550 个以内（`resources/` 内 ≤ 450 个），并为每个操作系统选择解压吞吐与终端兼容性确定最优的归档编码**，同时严格维持 `runtime-lock.json`、`primary-runtime-lock.json`、`FOUNDATION_SHELL_FILES` 逐字节校验与 `afterPack` 完整性门禁。

## 2. `I-01`：`primary-runtime` Python 载荷归档化与后台按需透明物化

### 2.1 架构原理与平台作用域界定（默认聚焦 `win-x64`）

`resources/primary-runtime/` 包含三部分：`dependencies/node`（单个 `node.exe` / `bin/node`）、`dependencies/pnpm`（桌面壳插件管理必需）以及 `dependencies/python`（CPython 3.12.14 + 13 个数据处理与 Office wheel，Windows 下经裁剪与 `python312.zip` 归档后仍含 **2,433 个散装文件**、`115,150,411` B）。

1. **为什么启动期完全解耦**：桌面壳自身启动、首启插件装配、IAM 登录以及常规对话、邮件、会议、研发工作台功能**均不调用内置 Python**；内置 Python 仅在 Agent 会话调用 `load_workspace_dependencies` 或运行随包 Office/数据技能脚本时才被访问。
2. **为什么 `--python-archive` 默认仅在 `win-x64` 启用（规避 POSIX `copyPrimaryRuntime` 深拷贝陷阱）**：
   - **Windows 痛点与契约优势**：Windows NSIS 安装时把文件逐个写入 NTFS 并触发 Defender `WdFilter` 逐句柄扫描；同时 `packages/forge-enterprise-bundle/cordis.patch.yml` 在 `win32` 下将 `primaryRuntime.root` 置为 `undefined`（上游直接在 `DSH_PRIMARY_RUNTIME` 原地使用，**从不调用 `copyPrimaryRuntime`**）。
   - **macOS / Linux 差异**：macOS `.dmg`（`ULFO`）与 Linux `.deb`（`gz`/`zstd`）天然以流式镜像/包解压且无 `WdFilter` 瓶颈；更重要的是，非 Windows 平台上游首次调用工具时会执行 `copyPrimaryRuntime(source, ~/.dsh/dsh-runtimes/dsh-primary-runtime)`（内部为 `cp(..., { recursive: true, dereference: true })`），若将 `source` 指向含 `node`/`pnpm` 符号链接的缓存槽位，反而会把 128 MiB `node` 二进制深拷贝一份。因此 `--python-archive` 在 `build-desktop-installer.mjs` 中**默认仅对 `win-x64` 开启**，macOS/Linux 保持原位直出（归档编解码器本身完整实现 POSIX 相对软链支持，供跨平台单测与按需显式开启验证）。

### 2.2 构建暂存与 `afterPack` 完整性门禁改造

1. **严格在 `copyPrimaryRuntime` 与 `smokePayload` 全部通过后归档（`scripts/stage-primary-runtime.mjs`）**：
   - `stagePrimaryRuntime` 照常解包 Node、Python、13 个 wheel 与 pnpm，调用 `tool.copyPrimaryRuntime(payload, destination, manifest)` 并在真实 `destination` 上完整跑通 `smokePayload`（`pip check`、`venv`、Office 文档读写与双时区字节码核验）。
   - **仅当 `smokePayload` 通过且传入 `--python-archive` 时**，将 `destination/dependencies/python` 打包为 `destination/python-runtime.tar.zst`（`zstd` 压缩级别 19，固定字典序条目与固定 `mtime`）。
2. **扩展确定性 `tar+zstd` 编解码器以支持受控相对符号链接（`python-runtime-archive.mjs`）**：
   - 不同于拒绝一切符号链接的 `office-engine.mjs`，`python-runtime-archive.mjs` 显式支持普通文件（`typeflag '0'`）、目录（`typeflag '5'`）与**相对符号链接（`typeflag '2'` 及 PAX `linkpath` 扩展头）**，保留可执行权限位。
   - **路径逃逸硬门禁**：归档与解压双向校验每个条目路径及 symlink `linkpath` 解析后的目标路径必须严格位于 `dependencies/python` 根目录之内（拒绝绝对路径、盘符前缀、硬链接 `typeflag '1'`、设备节点及越界 `..`），并校验 POSIX `primaryRuntimePythonAliases`（`bin/python`、`bin/python3`）完整性。
3. **生成旁路清单并补齐 `afterPack` 逐字节校验（`scripts/lib/desktop-archive.mjs`）**：
   - 写出 `primary-runtime/python-runtime-manifest.json`（schema `heluo-python-runtime-archive/1`，记录 `target`、`pythonVersion`、`payloadDigest`、`archive`、`sha256`、`compressedBytes`、`unpackedBytes`、`fileCount`），回读校验一致后移除 `destination/dependencies/python` 散装目录。
   - 升级 `scripts/lib/desktop-archive.mjs`（现行仅校验 `app.asar` 与 `dsh/`）：在 `afterPack` 阶段额外逐字节核对打包产物 `extraResources/primary-runtime/` 下的 `runtime.json`；当存在 `python-runtime-manifest.json` 时核对清单与 `python-runtime.tar.zst` 的字节长度与 SHA-256，不匹配立即阻断发包。

### 2.3 Windows 运行期非阻塞物化、`child_process` 锁等待兜底与跨升级复用

1. **版本化非漫游物化槽位与零拷贝目录联接**：
   - 槽位路径：`%LOCALAPPDATA%\heluo-forge\primary-runtime\<payloadDigest[:16]>\`。
   - 槽位组装：写入随包校验过的 `runtime.json`；`dependencies\node` 与 `dependencies\pnpm` 通过 Windows 目录联接（`fs.symlinkSync(target, path, 'junction')`，**无需管理员权限，0 字节复制**）指向安装目录只读的 `resources\primary-runtime\dependencies\{node,pnpm}`；`dependencies\python` 为 `python-runtime.tar.zst` 原子解压出的真实目录，完成后写入 `.ready.json`（含 `sha256` 与 `fileCount`）。
   - `layout.mjs` 将 `DSH_PRIMARY_RUNTIME` 与 `HELUO_PRIMARY_RUNTIME` 指向该槽位；在安装目录仍保留原位 `resources\primary-runtime\dependencies\{node,pnpm}` 供壳自身 `RUNTIME_NODE` 与 `RUNTIME_PNPM` 0 ms 直接调用。
2. **彻底消除主线程阻塞：独立低优子进程后台预热 + `child_process` 锁等待兜底**：
   - **路径 A（首帧后 `+4.0s` 独立辅助进程预热，主进程事件循环零阻塞）**：工作台首帧稳定满 **4.0 秒**（排在 `+3.0s` V8 编译缓存刷写与 `.heluo-foundation-lock` 空闲之后，见 `055D §7.3`）且未处于退出/更新态时，若 `.ready.json` 已匹配当前 `sha256`，主进程 `< 1 ms` 直接记录 `cache-hit`；若未物化，主进程派生**独立 `ELECTRON_RUN_AS_NODE=1` 后台提取子进程**（绝不在 Electron 主线程同步调用 `zstdDecompressSync` 解压百兆归档！）：检查可用空间 `>= unpackedBytes * 2` → 获取跨进程 `.extract.lock`（带 PID 与进程启动时间戳防死锁）→ 流式校验解压至同卷 `.staging-<uuid>` → 原子 `rename` 到位并写 `.ready.json`（NVMe 上约 `1.5–3.0 秒` 完成）→ 异步清扫旧摘要槽位 `pruneStalePythonRuntimes`。
   - **路径 B（极早期 Host 工具调用按需单飞等待——修正 `Module._resolveFilename` 误区）**：`installLazyOfficeEngine` 所用的 `Module._resolveFilename` 仅能拦截 Node 模块导入，**无法拦截 `python.exe` 二进制派生**。因此在 `embedded-cli.mjs` / `physical-paths.mjs` 的 `child_process` 拦截层（覆盖 `spawn`、`execFile`、`spawnSync`、`execFileSync`）增加目标前缀判断：当可执行路径落于 `<slot>\dependencies\python\` 且 `.ready.json` 尚未就绪时，异步调用自动触发/等待同一后台提取进程释放 `.extract.lock` 后无缝继续执行，同步调用以有界轮询锁文件或内联提取兜底，确保 `0–7 秒` 冷首装窗口内即使立即发起 Python 工具调用也 100% 零 `ENOENT`（交互式外部终端直接读取 `$HELUO_PRIMARY_RUNTIME` 亦在首帧 `+4s` 预热窗口内自然收敛）。
3. **跨升级零写盘与真实卸载清理**：
   - 常规业务迭代（如 `v0.3.2` → `v0.3.3`）不升级底层 CPython 与 wheel，`payloadDigest` 不变：Windows NSIS 覆盖升级**少删 2,433 个旧文件、少写 2,433 个新文件**，升级后首次启动直接 `< 1 ms` `cache-hit`。
   - 真实卸载时，`scripts/lib/desktop-cli-unregister.mjs` 尽力清理 `%LOCALAPPDATA%\heluo-forge\primary-runtime\` 缓存目录，不留磁盘残余。

## 3. `I-02`：多端安装包压缩算法确定性分级治理

### 3.1 修复 macOS DMG `UDBZ`（`bzip2`）慢解码陷阱

- **根因定位**：`scripts/build-desktop-installer.mjs` 配置 `compression: windows ? 'normal' : 'maximum'`，使 `electron-builder` 将 macOS DMG 隐式设为单线程 `UDBZ`（`bzip2`），拖慢挂载与拖入拷贝速度。
- **确定性改造**：在 `builderConfig.dmg` 显式声明 `format: 'ULFO'`（Apple 原生硬件加速 LZFSE，macOS 10.11+ 全系支持，解压吞吐较 `UDBZ` 提升 3–5 倍），并同步在 `tests/build-desktop-installer.test.mjs` 锁定该配置断言。

### 3.2 Linux `.deb` 压缩算法确定性默认 `'gz'` 与 `--deb-compression` 构建开关

- **根因与兼容约束**：`compression: 'maximum'` 使 `electron-builder`（底层 `fpm`）默认产出高压缩 `data.tar.xz`，在飞腾 D2000 / 鲲鹏 920 等国产 ARM64 终端上 `apt install` 解包缓慢；但统信 UOS 20 旧版基线（`dpkg 1.19.7`）不支持 `data.tar.zst`。
- **确定性改造（消除构建期悬空分支）**：
  1. 在 `scripts/build-desktop-installer.mjs` 中将 `deb` 默认配置固定为 **`deb: { afterInstall: LINUX_AFTER_INSTALL, compression: 'gz' }`**（`zlib` 解压吞吐比 `xz -9` 快 **3–4 倍**，且对银河麒麟 V10 与统信 UOS 20 全系 `dpkg` **100% 零兼容风险**）；
  2. 新增显式 CLI 构建开关 `--deb-compression <gz|zstd|xz>`（缺省 `gz`）：当面向已由 `dpkg-deb --help | grep -q zstd` 确认的纯银河麒麟 V10 SP1+ / Ubuntu 22.04+ 环境构建专包时，可显式传入 `--deb-compression zstd`（通过 `deb.compression` / `fpm` 参数下发），获得 5–10 倍极限解包速度。

### 3.3 Windows NSIS `heluo-7za` 多线程解压与 32 位安全整数回执

- **维持非固实 `normal` 压缩契约**：Windows NSIS `.blockmap` 块级差分升级要求归档保持非固实 `compression: 'normal'`，此项维持不变。
- **加固 `scripts/lib/desktop-nsis-direct-extract.mjs` 与 `diagnostic.mjs`（规避 NSIS 32 位整数溢出与无浮点限制）**：
  1. 显式向 `heluo-7za.exe` 传入 `-mmt=on`（保留 `-bd -bb0` 静默输出，不遍历 `$INSTDIR` 计数以免拖慢安装）；
  2. **构建期注入精确整数字面量**：NSIS 原生 `IntOp` 仅支持 32 位有符号整数（超过 2 GiB 即溢出且无浮点除法）。因此在打包期由 `summarizeResources(resourcesDir).onDisk` 直接算出归档外精确文件数 `files` 与总字节数 `bytes`，以构建期常数字面量写入 `heluoWriteInstallTiming` 生成的 `$INSTDIR\resources\install-timing.json`（新增整数键 `"extractedFileCount"` 与 `"extractedBytes"`），NSIS 运行期仅用 `System::Call kernel32::GetTickCount64()l.r0` / 差值记录整数毫秒 `"extractMs"`；
  3. **Node 侧计算吞吐指标**：桌面壳首次启动在 `services/forge-desktop/src/diagnostic.mjs`（`installTimingEntry`）消费回执时，使用 Node 64 位双精度浮点由 `extractedBytes` 与 `extractMs` 安全计算 `extractThroughputMiBps` 记入 `first-run.log`。

## 4. `I-03`：桌面壳源码 `esbuild` 预打包与受控文件保真

### 4.1 严守 `FOUNDATION_SHELL_FILES` 逐字节恒等门禁

`scripts/lib/desktop-archive.mjs` 中的 `verifyRuntimeArchive` 强制校验 `app.asar` 内三项受控文件（`FOUNDATION_SHELL_FILES`）必须与工作树源文件**逐字节 100% 恒等**，且运行期存在 `import.meta.url` 相对路径寻址：

- `src/telemetry/schema.mjs`
- `src/foundation-web.patch.yml`
- `src/init-enterprise-plugin.mjs`
- `runtime-lock.json`（由 `../runtime-lock.json` 相对读取）

### 4.2 保真分层预打包架构（`scripts/bundle-desktop-shell.mjs`）

1. **受控文件原样保真**：构建暂存阶段将上述 4 个受控文件按原路径原样拷入暂存树，并在 `esbuild` 中将 `./telemetry/schema.mjs` 与 `./init-enterprise-plugin.mjs` 标记为外部相对引用（`external`），确保 `verifyRuntimeArchive` 字节比对与 `import.meta.url` 相对路径 **100% 零断裂**。
2. **三大高频启动入口紧凑打包**：使用仓库已锁定的 `esbuild`（`format: 'esm'`, `platform: 'node'`, `target: 'node24'`, `splitting: true`, `minify: false`, `external: ['electron', './telemetry/schema.mjs', './init-enterprise-plugin.mjs']`）打包：
   - `src/main.mjs`（将启动期必经的 `shell.mjs` 与 `src/shell/*.mjs` 合并为单一紧凑主入口，同时保持 `updater.mjs`、`iam-login.mjs`、`trusted-open.mjs`、`iam-probe.mjs`、`desktop-integration.mjs`、`install-environment.mjs` 为动态 `import()` 独立懒加载 `src/chunks/*.mjs`）；
   - `src/embedded-cli.mjs`（合并 `physical-paths.mjs`、`office-engine.mjs`、`python-runtime-archive.mjs`、`compile-cache.mjs` 为单文件子进程引导器，使 `hostHookSetupMs` 趋近 `0–1 ms`）；
   - `src/foundation-verifier-lite.mjs`（约 25 KB 独立只读核验入口，供日常启动免加载 383 KB 全量安装器，见 `055D §4`）。
3. **确定性与构建回退开关**：固定 banner/构建参数使相同源码两次打包字节 100% 一致（稳定 `NODE_COMPILE_CACHE` 键），同步更新 `tests/build-desktop-installer.test.mjs` 验证打包结构，并提供 `--no-bundle-shell`（或 `HELUO_DESKTOP_NO_BUNDLE_SHELL=1`）一键回退散装源码打包。
4. **`primary-runtime/dependencies/pnpm` 冗余文档清理**：在 `stagePnpm` 解包并校验后，清理 `pnpm` 包内非运行期的 `.d.ts`、`.map` 与 Markdown 说明文件，进一步削减 `extraResources` 散装文件数。

## 5. `I-04`：企业终端安全软件（Defender / EDR）友好交付配套措施

1. **企业代码签名准入路径**：在 `deploy/clients/README.md` 与跨团队问询清单中明确 Windows Authenticode（企业 AD CS 受信任代码签名证书或公信 OV/EV 证书）与 macOS Developer ID 签名接入点，大幅降低 Defender / SmartScreen 首次落盘与 `CreateProcess` 启发式扫描延迟。
2. **企业 IT 终端安全白名单基线建议**：在运维部署手册提供面向企业终端管理员的可选 EDR 性能优化建议（仅针对受控安装目录 `%LOCALAPPDATA%\Programs\Heluo Forge Enterprise\` 与非漫游运行时缓存 `%LOCALAPPDATA%\heluo-forge\` 的脚本解包信任建议，绝不在安装器内执行任何篡改终端安全软件策略的命令，严守企业安全合规红线）。
