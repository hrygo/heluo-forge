# 首启初始化提速专项方案：子进程合批、预烘焙离线种子与域隔离入库

## 文档信息

| 项 | 内容 |
|---|---|
| 文档编号 | CORP-DSH-PLAN-055C |
| 文档名称 | 首启初始化提速专项方案：子进程合批、预烘焙离线种子与域隔离入库 |
| 版本 | V1.1.0 |
| 文档状态 | 草案 |
| 密级 | — |
| 编制 | 平台组（代拟） |
| 负责 | 平台组（代拟） |
| 审核 | 待定 |
| 批准 | 待定 |
| 最后更新 | 2027-01-02 |
| 门禁 | G2（全新首启子进程 ≤ 2 次、存量升级首启 ≤ 4 次，严守只读运行期 node_modules、回滚快照与 CORP-DSH-ENG-004 凭据域隔离契约） |

> 所属主计划：[小原 Work 桌面端首装、首启与日常启动提速实施方案](../2027-01-02-desktop-install-and-startup-speed-optimization-plan.md)（CORP-DSH-PLAN-055）。
> 编制依据：[桌面壳启动流程与失败模式](../../design/services/desktop-shell/03-lifecycle-and-failure-modes.md)（CORP-DSH-DESIGN-025C）、[DSH 插件高阶规范](../../engineering/dsh-plugin-conventions.md)（CORP-DSH-ENG-003 P12）、[SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（CORP-DSH-ENG-004）、[业界最佳实践与基线诊断](01-industry-benchmarks-and-baseline-diagnosis.md)（CORP-DSH-PLAN-055A）、[PLAN-055 的 EGM 评审与处置](../../engineering/reviews/2027-01-02-desktop-install-and-startup-speed-egm.md)及 `scripts/init-enterprise-plugin.mjs`、`services/forge-desktop/src/first-run.mjs` 源码。
> 关联文档：[河洛桌面壳详细设计](../../design/services/desktop-shell.md)（CORP-DSH-DESIGN-025）、[首装提速专项方案](02-first-install-io-and-packaging-plan.md)、[日常启动与渲染提速专项方案](04-daily-startup-critical-path-and-renderer-plan.md)。

## 1. 设计目标与事务边界

员工首次启动（或版本升级触发受管底座更新）时，界面停留在「正在初始化工作环境」状态页。经 EGM 对抗评审核验，**在 Windows Web Host 已挂载运行期间绝不可由后台 `pnpm` 在线改写活跃 `profiles/heluo-desktop/node_modules`**（否则会触发 NTFS 文件句柄冲突 `EPERM`/`EBUSY` 并破坏 `prepareDesktopRollback` 对全量 `selection.dependencies` 的完整性前置假设）。

因此，本专项确立**「全新首启预烘焙种子秒级展开 + 存量升级前置合批零双写」**的双轨架构：在 100% 保持 `heluo-desktop` 隔离性、`Foundation v1` 核验强度、回滚快照与 `CORP-DSH-ENG-004` 凭据域隔离不变量的前提下，将**全新首启耗时缩短 60%–75%（子进程 ≤ 2 次）**，将**存量升级首启耗时缩短 35%–50%（子进程 ≤ 4 次）**。

## 2. `F-01`：首启预检与模板创建单进程合批（`--heluo-init-preflight`）

### 2.1 现存串行开销

当前 `scripts/init-enterprise-plugin.mjs` 在执行包装配前，串行发起 3 组调用（累计派生 **4 次子进程**）：

1. `verifyFoundationHost`：`exec(dsh, ['--version'])`；
2. `createProfile`（profile 缺失时）：`exec(dsh, ['--profile', 'heluo-desktop', '--from-default-profile', 'web', '--dump-config'])`；
3. `verifyFoundationPnpm`：`exec(dsh, ['plugin', '--profile', 'heluo-desktop', '--version'])`（DSH 内部再二跳拉起 `node pnpm.mjs --version`）。

在 Windows 虚拟桌面与麒麟 ARM 终端上，仅这四次前置探针进程便消耗 3–6 秒墙钟时间。

### 2.2 合批协议设计

1. **在 `services/forge-desktop/src/embedded-cli.mjs` 新增受控子命令 `--heluo-init-preflight`**：
   - 调用格式：`ELECTRON_RUN_AS_NODE=1 <execPath> <embedded-cli.mjs> --heluo-init-preflight --profile heluo-desktop [--create-if-missing]`（仅接受固定 `heluo-desktop` 参数，其余参数直接 `BAD_ARGUMENT` fail-closed）。
   - **单进程内一次模块加载完成四步**：
     - **步骤 A（宿主版本核验）**：读取受管内嵌 `@deepseek-ai/dsh/package.json` 版本号（并可按需执行一次 `--version` 校验一致性），若不匹配 `verifiedDsh` 直接输出 `HOST_VERSION_UNVERIFIED`；
     - **步骤 B（锁定 pnpm 核验，免二跳子进程）**：在同一进程内校验 `packageManagerFor` 绑定的受管 `primary-runtime/dependencies/pnpm` 入口可读性及其 `package.json` 版本，不匹配直接返回 `PNPM_VERSION_UNVERIFIED`；
     - **步骤 C（按需模板初始化与基线配置导出）**：检查 `$DSH_HOME/profiles/heluo-desktop/package.json` 是否存在；不存在且带 `--create-if-missing` 时执行 `--profile heluo-desktop --from-default-profile web --dump-config`；已存在时直接执行 `--profile heluo-desktop --dump-config` 导出回滚基线 `oldDump`；
     - **步骤 D（预热 V8 编译缓存，联动 `F-04`）**：退出前主动调用 `module.flushCompileCache()`。
   - 输出结构：通过受控 JSON 响应头行输出 `{ hostVersion, pnpmVersion, profileCreated, timings }`，后跟完整 `dumpConfig` YAML 正文。
2. **向后兼容能力协商**：
   - 在 `init-enterprise-plugin.mjs` 的 `CAPABILITIES` 数组新增 `'batched-init-preflight'`；
   - 桌面壳传入 `batchedPreflight: true` 时走单进程合批；独立 CLI 维护或旧版壳未传该标志时保留原有分步调用，零兼容性断裂。

## 3. `F-02`：预烘焙离线 Profile 种子与套件增量收敛

### 3.1 为什么废除「首帧后在线 `pnpm` 补装」并直接落地预烘焙离线种子

EGM 评审对 `scripts/init-enterprise-plugin.mjs` 与 Windows 运行期的交叉审计表明：

1. 若在 Web Host 启动 5 秒后后台执行 `dsh plugin add <disabledExtensions>`，`pnpm` 重整 `profiles/heluo-desktop/node_modules/.pnpm` 虚拟存储目录时，极易与正在服务请求的 Windows DSH Host 进程发生 NTFS 文件锁冲突（`EPERM` / `EBUSY`）；
2. `prepareDesktopRollback`（`init-enterprise-plugin.mjs` 回滚归档准备阶段）假定已安装 profile 中所有受管 `selection.dependencies`（含未勾选的 `disabledExtensions`）均已完整就位，延迟补装会在「首启刚完成 → 立即升级/回滚」边界窗口引入不完整依赖树风险；
3. 与此同时，每一个桌面安装包在 CI 构建期早已锁定了**唯一的 `@deepseek-ai/dsh` 版本、唯一的 `pnpm` 版本以及确定性的 `enterprise-assets/*.tgz`**，且网络区域适用组合仅 `dev` 与 `office` 两种有限枚举！在员工终端重复运行耗时 15–40 秒的 `pnpm` 依赖图求解与数千小文件二次解包完全是无谓重复计算。

因此，**废除运行期在线 `pnpm` 补装方案**，将**构建期预烘焙离线 Profile 种子（`profile-seed-<zone>.tar.zst`）**直接确立为 `Wave 2 (PR-5)` 全新首启主路径。

### 3.2 全新首启主路径：构建期预烘焙 `profile-seed-<zone>.tar.zst` 秒级原子展开

1. **构建期沙箱预烘焙（`scripts/stage-profile-seed.mjs`）**：
   - 在打包暂存阶段，创建隔离临时 `$DSH_HOME`，对 `zone ∈ {'dev', 'office'}` 分别使用随包 `node`、`pnpm`、`dsh` 与 `init-enterprise-plugin.mjs` 真实跑完一次完整的全新离线装配（包含 `@heluo/forge-enterprise-bundle`、对应区域适用套件以及所有默认未启用的 `disabledExtensions`——全部写入 `dependencies` 且从 `dsh.profile.bundles` 取消勾选，生成完整 `.heluo-enterprise-install.json` 回执并通过 `--patch foundation-web.patch.yml --dump-config` 门禁核验）。
   - 校验预烘焙出的 `profiles/heluo-desktop/` 内**零宿主机绝对路径残留**（全部 `node_modules` 符号链接均为包内相对路径，将平台换行与权限规范化），连同离线回滚所需最小元数据打包为 `resources/enterprise-assets/profile-seeds/profile-seed-<zone>.tar.zst`（单种子高压缩后仅数 MB），并写入 `employee-manifest.json` 与 `SHA256SUMS` 纳入资产签名校验链。
2. **终端全新首启秒级展开（`$DSH_HOME/profiles/heluo-desktop` 不存在时）**：
   - **前置条件**：目标 `$DSH_HOME/profiles/heluo-desktop` 尚不存在，且未设置 `HELUO_DESKTOP_DISABLE_PROFILE_SEED=1`。
   - **原子事务步骤（全程在拉起 Web Host 之前完成，运行期 `node_modules` 100% 只读）**：
     1. 获取 `.heluo-desktop.heluo-foundation-lock` 维护锁，校验对应 `zone` 的 `profile-seed-<zone>.tar.zst` SHA-256，并用 `F-03a` 硬链接将 `.tgz` 归档零拷贝登记至 `$DSH_HOME/enterprise-archives/`（保证后续回滚材料 100% 齐备）；
     2. 流式解压 `profile-seed-<zone>.tar.zst` 至同卷临时目录 `$DSH_HOME/profiles/.heluo-desktop.seed-<uuid>`（Windows 下对目录链接自动按目标平台物化为标准 junction/相对链接，保持与本机 `pnpm` 产物一致），写入当前机器的 `.heluo-network-zone.json` 与 `.heluo-enterprise-config.json`，校验 `installedTreeSha256` 后**原子 `rename` 为 `$DSH_HOME/profiles/heluo-desktop`**（耗时约 **1–2 秒**）；
     3. 调用 `F-03b` 单进程 `--deliver-all-secrets` 完成凭据域隔离入库（**子进程 #1**）；
     4. 直接衔接 `D-01` 的 `--heluo-verified-serve` 单进程完成 `Foundation v1` `--dump-config` 门禁复核并原地启动 Web Host（**子进程 #2**，同时完成 `flushCompileCache`）！
   - **收益与安全**：全新首启完全省去终端 `pnpm` 冷启动与依赖解包，**总子进程派生从 12 次直降至 2 次**，同时所有 `disabledExtensions` 从第一秒起即完整存在于 `dependencies`（用户后续在设置页开启任意禁用插件无需补装，回滚快照亦 100% 完整）。

### 3.3 存量 Profile 覆盖升级路径：消除无差异 `pinSuiteMembers` 二次 `pnpm install`

当终端已存在旧版 `$DSH_HOME/profiles/heluo-desktop`（可能装有员工自定义插件或自定义启停状态）或显式设置 `HELUO_DESKTOP_DISABLE_PROFILE_SEED=1` 时，继续走标准受管增量升级链，并消除二次冗余安装：

- **问题根因**：当装配集合包含 `@heluo/forge-engineering-bundle` 时，现行 `installFoundation` 先执行一次 `dsh plugin add ... --offline`，随后 `pinSuiteMembers` 改写 `optionalDependencies` 后**无条件再执行一次完整的 `dsh plugin install --offline --ignore-scripts`**（多出 2 次 DSH + `pnpm` 子进程）。
- **确定性优化**：
  - 存量升级前若 `profile/package.json` 已持有合法的套件成员 `optionalDependencies` `link:` 声明，`dsh plugin add --offline` 会直接就地解析；
  - 在 `dsh plugin add` 完成后先调用 `suiteMemberPinErrors(profile)` 检查套件成员链接是否已精确指向新包且无版本漂移：**当 `suiteMemberPinErrors(profile).length === 0` 时直接跳过二次 `dsh plugin install`**，仅在链接缺失或套件成员结构变化时才执行 `pinSuiteMembers` 修复，将常规存量升级的包管理调用压至 1 次（配合 `F-01` + `F-03b` + `D-01`，存量升级总子进程稳定 **≤ 4 次**）。

## 4. `F-03`：归档暂存硬链接与域隔离单进程密钥入库

### 4.1 `stageDesktopArchive` 同卷硬链接优先（消除 `.tgz` 双写）

- **现状**：`stageDesktopArchive` 每次把 `resources/enterprise-assets/` 下的 `.tgz` 读入内存再 `writeFileSync` 复制写入 `$DSH_HOME/enterprise-archives/<digest[:12]>/<component>/`。
- **改造实现**：
  1. 在已校验源 `bundle.tarballPath` 为普通文件且长度、SHA-256 精确匹配清单的前提下，先构造同目录临时路径 `const temp = `${target}.${randomUUID()}.tmp``；
  2. 优先尝试 `linkSync(bundle.tarballPath, temp)`（同卷仅增加一个目录项 inode 引用，**0 字节数据写入**，耗时 `< 0.5 ms`），随后 `renameSync(temp, target)` 原子就位；
  3. **跨卷与权限安全回退**：遇到跨分区/跨盘符（`EXDEV`）、Linux `/opt` `root` 属主开启 `fs.protected_hardlinks=1`（`EPERM` / `EACCES`）或文件系统不支持（`ENOSYS` / `EINVAL`）时，自动无缝回退至既有 `writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' })` + `renameSync` 原子拷贝；由于两侧归档均为只读不可变制品（卸载旧版仅使硬链接计数减 1，`$DSH_HOME/enterprise-archives/` 数据块完整保留供回滚使用），硬链接与字节复制在回滚语义上 **100% 等价**。

### 4.2 遵循 `CORP-DSH-ENG-004` 域隔离的交付密钥单进程入库（`--deliver-all-secrets`）

- **现状与规范约束**：首启同时携带 IAM 客户端密钥与小原/Nacos 等普通凭据时，现行安装器分两次拉起 `heluo-forge.mjs` 子进程。依据 [SQLite 存储扩展与使用规范](../../engineering/sqlite-storage-conventions.md)（CORP-DSH-ENG-004 §2.1、§2.2），`iam-client-secret/<ref>` 专用存储端口与通用凭据端口 `setCredential` 具有严格隔离的数据契约与幂等替换语义（`set` / `previousIssuers` `replace` vs `--if-unchanged`），**单引用操作严禁强行拼合为跨表/跨域联合 SQL 事务**。
- **合规单进程设计（省去进程冷启税、保持存储域 100% 隔离）**：
  1. 在 `packages/forge-core-iam/bin/heluo-forge.mjs` 新增批量命令 `--deliver-all-secrets --if-unchanged`，经 `stdin` 接收结构化 JSON 信封（schema `heluo-delivered-secrets-batch/1`，含可选 `iamClientSecret` 对象与 `entries` 普通凭据数组）。
  2. **单进程加载、分域顺序独立提交**：
     - 仅启动 **1 次** Node 进程、加载 **1 次** `@heluo/forge-core-iam` 与 `@heluo/forge-core-credentials-keychain` 模块树；
     - 在既有 keychain 逻辑锁保护下，**第一步**通过官方 IAM 客户端密钥专用端口独立执行 `iamClientSecret` 的 `set`（或命中 `previousIssuers` 时 `replace`）并独立提交落盘；**第二步**逐条调用通用凭据官方 `setCredential` 接口（带 `ifUnchanged` 语义）各自独立提交，**绝不绕过专用端口、绝不合并为跨模型联合 SQL 事务**。
  3. 子进程按条目逐行输出脱敏状态 JSON（`{ kind, ref, status }`，不含任何密钥明文）；安装器仅对确认落盘成功的对应源密文文件逐个执行安全清理，某一条失败不影响已成功条目的独立幂等状态，下次启动可精确续传。

## 5. `F-04`：首启阶段编译缓存当场预热闭环

- `main.mjs` 生成子进程环境 `childrenOf` 时，`NODE_COMPILE_CACHE` 已注入所有首启子进程；
- 在 `embedded-cli.mjs` 的 `--heluo-init-preflight` 与 `--dump-config` 退出前全平台显式调用 `module.flushCompileCache()`；
- 在全新首启种子路径下，`D-01` 单进程完成首帧渲染后立即刷写 V8 编译缓存；在存量升级路径下，`--heluo-init-preflight` 编译好的 `@deepseek-ai/dsh` 核心字节码当场落盘，使紧随其后的 `dsh plugin add` 与 Web Host **从首启当次起即命中热字节码缓存**。
